"""
SQLAlchemy models for the metadata database (users and school metadata).
Separate from the read-only CSV data.
"""

from datetime import datetime, timezone

from sqlalchemy import (
    JSON,
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Table,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, relationship
from sqlalchemy.types import TypeDecorator


class UTCDateTime(TypeDecorator):
    """DateTime that is always timezone-aware, in and out.

    SQLite (used in tests, and for local dev) has no native tz-aware storage -
    it silently drops tzinfo on read-back even from a DateTime(timezone=True)
    column. This type re-attaches UTC on the way out (and normalizes to UTC on
    the way in) so every datetime the app sees is aware, on any backend.
    """

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)

    def process_result_value(self, value: datetime | None, dialect) -> datetime | None:
        if value is not None and value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value


class Base(DeclarativeBase):
    pass


# Association tables for many-to-many relationships
school_geographical_neighbors = Table(
    "school_geographical_neighbors",
    Base.metadata,
    Column("school_id", Integer, ForeignKey("schools.id"), primary_key=True),
    Column("neighbor_id", Integer, ForeignKey("schools.id"), primary_key=True),
)

school_statistical_neighbors = Table(
    "school_statistical_neighbors",
    Base.metadata,
    Column("school_id", Integer, ForeignKey("schools.id"), primary_key=True),
    Column("neighbor_id", Integer, ForeignKey("schools.id"), primary_key=True),
)

user_schools = Table(
    "user_schools",
    Base.metadata,
    Column("user_id", Integer, ForeignKey("users.id"), primary_key=True),
    Column("school_id", Integer, ForeignKey("schools.id"), primary_key=True),
)


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)
    username = Column(String, nullable=False, unique=True, index=True)
    is_active = Column(Boolean, nullable=False, default=True)
    is_admin = Column(Boolean, nullable=False, default=False)
    oidc_sub = Column(String, nullable=True, unique=True, index=True)
    email = Column(String, nullable=True, unique=True)

    # Many-to-many with schools
    schools = relationship(
        "School",
        secondary=user_schools,
        back_populates="users",
    )


class ApiKey(Base):
    """Admin-issued key for the pseudonymous data export (GET /export).

    Admin-issued keys start unclaimed (no hash): the recipient reveals the
    key once via an emailed claim link, which is when the hash is stored.
    """

    __tablename__ = "api_keys"

    id = Column(Integer, primary_key=True)
    email = Column(String, nullable=True)  # Null for CLI-issued keys
    name = Column(String, nullable=True)
    notes = Column(String, nullable=True)
    prefix = Column(String, nullable=True)
    key_hash = Column(String, nullable=True, unique=True, index=True)
    created_at = Column(
        UTCDateTime, nullable=False, default=lambda: datetime.now(timezone.utc)
    )
    claimed_at = Column(UTCDateTime, nullable=True)
    expires_at = Column(UTCDateTime, nullable=True)  # Null: never expires
    revoked_at = Column(UTCDateTime, nullable=True)
    last_used_at = Column(UTCDateTime, nullable=True)
    use_count = Column(Integer, nullable=False, default=0, server_default="0")
    # Null for CLI-issued keys, or once the issuing admin is deleted.
    created_by_user_id = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    created_by = relationship("User")


class AuditEvent(Base):
    """WHO did WHAT and WHEN. Append-only; written by glow_api.audit."""

    __tablename__ = "audit_events"

    id = Column(Integer, primary_key=True)
    ts = Column(UTCDateTime, nullable=False, index=True)
    # A user's email, "<email or key name>#<short code>" for an API key,
    # "anonymous", "cli" or "system:<job>".
    actor = Column(String, nullable=False)
    action = Column(String, nullable=False)  # e.g. "user.create"
    status_code = Column(Integer, nullable=True)  # Null outside HTTP requests
    details = Column(JSON, nullable=True)


class StudentIdPrefix(Base):
    """A prefix handed to a school's staff for generating student IDs. The
    unique constraint makes concurrent reservations collide, not duplicate."""

    __tablename__ = "student_id_prefixes"
    __table_args__ = (UniqueConstraint("school_id", "prefix"),)

    id = Column(Integer, primary_key=True)
    school_id = Column(
        Integer, ForeignKey("schools.id", ondelete="CASCADE"), nullable=False
    )
    prefix = Column(String, nullable=False)
    created_at = Column(
        UTCDateTime, nullable=False, default=lambda: datetime.now(timezone.utc)
    )
    # Null once the reserving user is deleted; the prefix row must stay, as
    # the row count drives the next prefix.
    created_by = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )


class School(Base):
    __tablename__ = "schools"

    id = Column(Integer, primary_key=True)
    name = Column(String, nullable=False, unique=True, index=True)
    size = Column(String, nullable=True)  # e.g., "Small", "Medium", "Large"
    category = Column(String, nullable=True)  # e.g., "Academy", "Comprehensive"
    # Raw ODK submission "school" field value this school is linked to. Join
    # key for matching submission data - kept separate from `name` so an
    # admin can rename a school for display without breaking the link, and
    # so a school with no ODK data yet (not onboarded) can exist with this
    # left null.
    odk_school_id = Column(String, nullable=True, unique=True, index=True)

    # Many-to-many with users
    users = relationship(
        "User",
        secondary=user_schools,
        back_populates="schools",
    )

    # Self-referential many-to-many for geographical neighbors
    geographical_neighbors = relationship(
        "School",
        secondary=school_geographical_neighbors,
        primaryjoin=id == school_geographical_neighbors.c.school_id,
        secondaryjoin=id == school_geographical_neighbors.c.neighbor_id,
        backref="geographical_neighbor_of",
    )

    # Self-referential many-to-many for statistical neighbors
    statistical_neighbors = relationship(
        "School",
        secondary=school_statistical_neighbors,
        primaryjoin=id == school_statistical_neighbors.c.school_id,
        secondaryjoin=id == school_statistical_neighbors.c.neighbor_id,
        backref="statistical_neighbor_of",
    )
