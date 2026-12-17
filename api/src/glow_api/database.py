"""
Database configuration and session management for metadata database.
"""

import random
from collections.abc import Generator
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
from alembic.config import Config
from sqlalchemy import create_engine, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

from alembic import command
from glow_api import check_digit
from glow_api.demo_schools import demo_school_name, is_demo_school
from glow_api.metadata_models import (
    ApiKey,
    School,
    StudentIdPrefix,
    User,
    school_geographical_neighbors,
    school_statistical_neighbors,
    user_schools,
)
from glow_api.settings import settings


def create_metadata_engine(database_url: str):
    engine_kwargs = {}

    if make_url(database_url).get_backend_name() == "sqlite":
        engine_kwargs["connect_args"] = {"check_same_thread": False}

    return create_engine(database_url, **engine_kwargs)


# Create engine for metadata database
engine = create_metadata_engine(settings.METADATA_DATABASE_URL)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def _alembic_ini_path() -> Path:
    """Locate alembic.ini in the project (supports both dev and installed modes)."""
    import os

    # Allow override via environment variable (for production deployments)
    env_path = os.getenv("GLOW_ALEMBIC_INI")
    if env_path:
        path = Path(env_path)
        if path.exists():
            return path
        raise FileNotFoundError(
            f"GLOW_ALEMBIC_INI points to non-existent file: {env_path}"
        )

    # Search upward from current file (for development/editable installs)
    here = Path(__file__).parent
    level = 0
    while level < 5:
        ini = here / "alembic.ini"
        if ini.exists():
            return ini
        here = here.parent
        level += 1
    raise FileNotFoundError(
        "alembic.ini not found within 5 parent directories of database.py. "
        "Ensure it is present in the api/ directory or set GLOW_ALEMBIC_INI."
    )


def run_migrations() -> None:
    """Apply all pending Alembic migrations (used at application startup)."""
    import logging

    logger = logging.getLogger(__name__)

    logger.info("run_migrations: Finding alembic.ini...")
    ini_path = _alembic_ini_path()
    logger.info(f"run_migrations: Found at {ini_path}")
    cfg = Config(str(ini_path))
    cfg.set_main_option("script_location", str(ini_path.parent / "alembic"))
    cfg.set_main_option("prepend_sys_path", str(ini_path.parent / "src"))
    # Override the URL from settings so env vars are respected
    cfg.set_main_option("sqlalchemy.url", settings.METADATA_DATABASE_URL)
    logger.info("run_migrations: Running alembic upgrade...")
    logger.info(
        f"run_migrations: Database URL: {settings.METADATA_DATABASE_URL.split('@')[1] if '@' in settings.METADATA_DATABASE_URL else 'unknown'}"
    )

    try:
        command.upgrade(cfg, "head")
        logger.info("run_migrations: Upgrade complete")
    except Exception as e:
        logger.error(f"run_migrations: Failed with error: {e}")
        raise


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency that provides a database session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# User CRUD operations
def get_user_by_username(db: Session, username: str) -> User | None:
    return db.query(User).filter(User.username == username).first()


def normalise_email(email: str | None) -> str | None:
    email = (email or "").strip().lower()
    return email or None


def get_user_by_email(db: Session, email: str) -> User | None:
    normalised = normalise_email(email)
    if normalised is None:
        return None
    return db.query(User).filter(User.email == normalised).first()


def get_user_by_sub(db: Session, oidc_sub: str) -> User | None:
    return db.query(User).filter(User.oidc_sub == oidc_sub).first()


def get_unlinked_user_by_email(db: Session, email: str) -> User | None:
    """The user pre-registered with this email whose oidc_sub is still NULL."""
    normalised = normalise_email(email)
    if normalised is None:
        return None
    return (
        db.query(User).filter(User.email == normalised, User.oidc_sub.is_(None)).first()
    )


def get_user_by_id(db: Session, user_id: int) -> User | None:
    return db.query(User).filter(User.id == user_id).first()


def upsert_user_by_sub(
    db: Session,
    oidc_sub: str,
    username: str | None = None,
    is_admin: bool = False,
    school_ids: list[int] | None = None,
) -> User:
    """Find or create the local User row for a given OIDC `sub`, syncing
    is_admin/school_ids to the given values on every call.

    Used by the demo-mode login
    to link a local row to an identity that only exists as a token
    claim - `get_user_by_sub` then finds a real row for the rest of the auth
    stack. `username` defaults to `oidc_sub` when creating a new row (only
    used then; an existing row's username is left alone here - that's
    `sync_user_claims`'s job).

    If no row matches `oidc_sub` but one already exists with the given
    `username` (necessarily with `oidc_sub` still NULL - e.g. a row made
    by the `create_user` path), that row is linked by attaching
    `oidc_sub` to it rather than attempting to insert a second row and
    hitting the `username` unique constraint.
    """
    user = get_user_by_sub(db, oidc_sub)
    if user is None and username is not None:
        user = get_user_by_username(db, username)
        if user is not None:
            user.oidc_sub = oidc_sub
    if user is None:
        user = User(
            username=username or oidc_sub,
            oidc_sub=oidc_sub,
            is_admin=is_admin,
        )
        db.add(user)
    else:
        user.is_admin = is_admin
    if school_ids is not None:
        schools = db.query(School).filter(School.id.in_(school_ids)).all()
        user.schools = schools
    db.commit()
    db.refresh(user)
    return user


def create_user(
    db: Session,
    username: str,
    is_active: bool = True,
    is_admin: bool = False,
    school_ids: list[int] | None = None,
    commit: bool = True,
    email: str | None = None,
) -> User:
    user = User(
        username=username,
        email=normalise_email(email),
        is_active=is_active,
        is_admin=is_admin,
    )
    if school_ids:
        schools = db.query(School).filter(School.id.in_(school_ids)).all()
        user.schools = schools
    db.add(user)
    db.commit() if commit else db.flush()
    db.refresh(user)
    return user


def update_user(
    db: Session,
    user: User,
    is_active: bool | None = None,
    is_admin: bool | None = None,
    school_ids: list[int] | None = None,
) -> User:
    if is_active is not None:
        user.is_active = is_active
    if is_admin is not None:
        user.is_admin = is_admin
    if school_ids is not None:
        schools = db.query(School).filter(School.id.in_(school_ids)).all()
        user.schools = schools
    db.commit()
    db.refresh(user)
    return user


def delete_user(db: Session, user: User) -> None:
    db.delete(user)
    db.commit()


def list_users(db: Session) -> list[User]:
    return db.query(User).all()


# School CRUD operations
def get_school_by_name(db: Session, name: str) -> School | None:
    return db.query(School).filter(School.name == name).first()


def get_school_by_odk_school_id(db: Session, odk_school_id: str) -> School | None:
    return db.query(School).filter(School.odk_school_id == odk_school_id).first()


def get_school_by_id(db: Session, school_id: int) -> School | None:
    return db.query(School).filter(School.id == school_id).first()


def _count_prefixes(db: Session, school_id: int) -> int:
    return (
        db.query(func.count(StudentIdPrefix.id))
        .filter(StudentIdPrefix.school_id == school_id)
        .scalar()
    )


MAX_PREFIX_LEN = 4  # student ID max 9 = prefix + 4 random + 1 check


class PrefixesExhausted(Exception):
    pass


def reserve_student_id_prefix(db: Session, school: School, user_id: int) -> str:
    """Reserve the school's next unused prefix. A concurrent reservation of the
    same prefix hits the unique constraint; retry with a fresh count."""
    attempts = 5
    for attempt in range(attempts):
        # shortcut: index = row count assumes prefix rows are never deleted
        # (except by school cascade); use max index + 1 if a deletion path is added.
        prefix = check_digit.prefix_for_index(_count_prefixes(db, school.id))
        if len(prefix) > MAX_PREFIX_LEN:
            raise PrefixesExhausted(school.id)
        db.add(StudentIdPrefix(school_id=school.id, prefix=prefix, created_by=user_id))
        try:
            db.commit()
            return prefix
        except IntegrityError:
            db.rollback()
    raise RuntimeError(f"Could not reserve a prefix after {attempts} attempts")


def create_school(
    db: Session,
    *,
    name: str,
    size: str | None = None,
    category: str | None = None,
    commit: bool = True,
) -> School:
    """Create a school with a generated, unique odk_school_id."""
    while True:
        code = check_digit.random_code(3)
        if get_school_by_odk_school_id(db, code) is None:
            break
    return create_demo_school(
        db, name=name, odk_school_id=code, size=size, category=category, commit=commit
    )


def create_demo_school(
    db: Session,
    *,
    name: str,
    odk_school_id: str,
    size: str | None = None,
    category: str | None = None,
    commit: bool,
) -> School:
    """Demo seeding only: keep the data's own school ID."""
    school = School(
        name=name, size=size, category=category, odk_school_id=odk_school_id
    )
    db.add(school)
    db.commit() if commit else db.flush()
    db.refresh(school)
    return school


def update_school(
    db: Session,
    school: School,
    name: str | None = None,
    size: str | None = None,
    category: str | None = None,
    commit: bool = True,
) -> School:
    if name is not None:
        school.name = name
    if size is not None:
        school.size = size
    if category is not None:
        school.category = category
    db.commit() if commit else db.flush()
    db.refresh(school)
    return school


def delete_school(db: Session, school: School) -> None:
    db.delete(school)
    db.commit()


def list_schools(db: Session) -> list[School]:
    return db.query(School).all()


def set_geographical_neighbors(
    db: Session, school: School, neighbor_ids: list[int], commit: bool = True
) -> School:
    """Set geographical neighbors for a school (reciprocal relationship)."""
    neighbors = db.query(School).filter(School.id.in_(neighbor_ids)).all()
    school.geographical_neighbors = neighbors

    # Make reciprocal
    for neighbor in neighbors:
        if school not in neighbor.geographical_neighbors:
            neighbor.geographical_neighbors.append(school)

    db.commit() if commit else db.flush()
    db.refresh(school)
    return school


def set_statistical_neighbors(
    db: Session, school: School, neighbor_ids: list[int], commit: bool = True
) -> School:
    """Set statistical neighbors for a school (reciprocal relationship)."""
    neighbors = db.query(School).filter(School.id.in_(neighbor_ids)).all()
    school.statistical_neighbors = neighbors

    # Make reciprocal
    for neighbor in neighbors:
        if school not in neighbor.statistical_neighbors:
            neighbor.statistical_neighbors.append(school)

    db.commit() if commit else db.flush()
    db.refresh(school)
    return school


# API key CRUD operations
def create_api_key(db: Session, **fields) -> ApiKey:
    api_key = ApiKey(**fields)
    db.add(api_key)
    db.commit()
    db.refresh(api_key)
    return api_key


def delete_api_key(db: Session, api_key: ApiKey) -> None:
    db.delete(api_key)
    db.commit()


def set_api_key_hash(
    db: Session, key_id: int, key_hash: str, prefix: str
) -> ApiKey | None:
    """Claim an unclaimed, live key. A single conditional UPDATE, so two
    concurrent claims of one link can't both succeed."""
    now = datetime.now(timezone.utc)
    claimed = (
        db.query(ApiKey)
        .filter(
            ApiKey.id == key_id,
            ApiKey.key_hash.is_(None),
            ApiKey.revoked_at.is_(None),
            or_(ApiKey.expires_at.is_(None), ApiKey.expires_at > now),
        )
        .update(
            {ApiKey.key_hash: key_hash, ApiKey.prefix: prefix, ApiKey.claimed_at: now},
            synchronize_session=False,
        )
    )
    db.commit()
    if not claimed:
        return None
    record = get_api_key_by_id(db, key_id)
    db.refresh(record)  # the bulk UPDATE bypassed the session's copy
    return record


def get_api_key_by_hash(db: Session, key_hash: str) -> ApiKey | None:
    return db.query(ApiKey).filter(ApiKey.key_hash == key_hash).first()


def get_api_key_by_id(db: Session, key_id: int) -> ApiKey | None:
    return db.query(ApiKey).filter(ApiKey.id == key_id).first()


def list_api_keys(db: Session) -> list[ApiKey]:
    return db.query(ApiKey).order_by(ApiKey.created_at.desc(), ApiKey.id.desc()).all()


def revoke_api_key(db: Session, api_key: ApiKey) -> ApiKey:
    if api_key.revoked_at is None:
        api_key.revoked_at = datetime.now(timezone.utc)
        db.commit()
        db.refresh(api_key)
    return api_key


def record_api_key_use(db: Session, api_key: ApiKey) -> None:
    # SQL-side increment: concurrent uses can't overwrite each other's count.
    db.query(ApiKey).filter(ApiKey.id == api_key.id).update(
        {
            ApiKey.use_count: ApiKey.use_count + 1,
            ApiKey.last_used_at: datetime.now(timezone.utc),
        },
        synchronize_session=False,
    )
    db.commit()


def grant_admins_all_schools(db: Session, commit: bool = True) -> int:
    """Grant all admin users access to all schools.

    Returns the number of admin users updated.
    """
    admins = db.query(User).filter(User.is_admin).all()
    all_schools = list_schools(db)

    updated_count = 0
    for admin in admins:
        # Set all schools for this admin
        admin.schools = all_schools
        updated_count += 1

    db.commit() if commit else db.flush()
    return updated_count


def sync_schools(
    db: Session,
    min_geographical: int = 2,
    min_statistical: int = 2,
    rng: random.Random | None = None,
    commit: bool = True,
) -> list[School]:
    """Top up neighbours and grant admins all schools. Never creates schools.

    Pass a seeded `rng` for reproducible neighbour assignment.
    """
    rng = rng or random
    schools = sorted(list_schools(db), key=lambda s: s.id)

    for school in schools:
        others = [s for s in schools if s.id != school.id]
        for current, minimum, setter in (
            (
                school.geographical_neighbors,
                min_geographical,
                set_geographical_neighbors,
            ),
            (school.statistical_neighbors, min_statistical, set_statistical_neighbors),
        ):
            have = {n.id for n in current}
            needed = min(minimum, len(others)) - len(have)
            available = [s for s in others if s.id not in have]
            if needed > 0 and available:
                picked = rng.sample(available, min(needed, len(available)))
                setter(db, school, [*have, *(n.id for n in picked)], commit=commit)

    grant_admins_all_schools(db, commit=commit)
    return schools


def seed_demo(db: Session, df: pd.DataFrame) -> None:
    """Reset to the demo state: one school per school ID in df, named from
    the demo seed plan (other codes get no school), and one `admin` user."""
    try:
        for table in (
            ApiKey.__table__,
            user_schools,
            school_geographical_neighbors,
            school_statistical_neighbors,
            User.__table__,
            School.__table__,
        ):
            db.execute(table.delete())
        if "school" not in df.columns:
            raise ValueError("DataFrame does not contain 'school' column")
        for odk_school_id in sorted(df["school"].dropna().unique()):
            if not is_demo_school(odk_school_id):
                continue  # left for the unknown-school drop
            create_demo_school(
                db,
                name=demo_school_name(odk_school_id),
                odk_school_id=odk_school_id,
                commit=False,
            )
        sync_schools(db, rng=random.Random(0), commit=False)
        create_user(db, username="admin", is_admin=True, commit=False)
        grant_admins_all_schools(db, commit=False)
        db.commit()
    except Exception:
        db.rollback()
        raise
