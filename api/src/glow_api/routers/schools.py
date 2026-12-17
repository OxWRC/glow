from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from glow_api import audit
from glow_api.auth import require_current_user
from glow_api.database import (
    get_db,
    get_school_by_id,
    list_schools,
    PrefixesExhausted,
    reserve_student_id_prefix,
)
from glow_api.models import (
    SchoolListResponse,
    SchoolRead,
    StudentIdPrefixCreated,
    UserRead,
)

router = APIRouter(prefix="/schools", tags=["schools"])


@router.get("", response_model=SchoolListResponse)
def get_schools(
    current_user: UserRead = Depends(require_current_user),
    db: Session = Depends(get_db),
) -> list[SchoolRead]:
    """
    List all schools the user can access.
    Admins can access all schools, regular users can only access their assigned schools.
    """
    all_schools = list_schools(db)

    # If user is admin, return all schools
    if current_user.is_admin:
        return [
            SchoolRead(
                id=s.id,
                name=s.name,
                size=s.size,
                category=s.category,
                odk_school_id=s.odk_school_id,
                geographical_neighbor_ids=[n.id for n in s.geographical_neighbors],
                statistical_neighbor_ids=[n.id for n in s.statistical_neighbors],
            )
            for s in all_schools
        ]

    # Otherwise, filter to only schools the user has access to
    user_school_ids = set(current_user.school_ids)
    accessible_schools = [s for s in all_schools if s.id in user_school_ids]

    return [
        SchoolRead(
            id=s.id,
            name=s.name,
            size=s.size,
            category=s.category,
            odk_school_id=s.odk_school_id,
            geographical_neighbor_ids=[n.id for n in s.geographical_neighbors],
            statistical_neighbor_ids=[n.id for n in s.statistical_neighbors],
        )
        for s in accessible_schools
    ]


@router.post(
    "/{school_id}/student-id-prefixes",
    response_model=StudentIdPrefixCreated,
    status_code=status.HTTP_201_CREATED,
)
def reserve_prefix(
    school_id: int,
    current_user: UserRead = Depends(require_current_user),
    db: Session = Depends(get_db),
) -> StudentIdPrefixCreated:
    """Reserve the next student ID prefix for a school.

    School staff only: admins are linked to every school, so membership is not
    enough - they are refused explicitly, so WRC can never generate logins.
    Bearer user tokens only (no API keys).
    """
    school = get_school_by_id(db, school_id)
    if school is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "School not found")
    if current_user.is_admin or school_id not in current_user.school_ids:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only school staff can generate student IDs"
        )
    try:
        prefix = reserve_student_id_prefix(db, school, current_user.id)
    except PrefixesExhausted:
        raise HTTPException(status.HTTP_409_CONFLICT, "prefixes_exhausted")
    audit.record(
        db,
        actor=current_user.email or current_user.username,
        action="student_ids.prefix_reserved",
        details={"school_id": school.id, "prefix": prefix},
    )
    return StudentIdPrefixCreated(prefix=prefix, odk_school_id=school.odk_school_id)
