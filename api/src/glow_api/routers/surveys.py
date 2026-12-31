"""Public survey list and links for a school. Takes only the school ID:
student IDs never reach the API (the dashboard appends them client-side)."""

import logging

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from glow_api.data import get_odk_client
from glow_api.database import get_db, get_school_by_odk_school_id
from glow_api.models import Survey, SurveyLink, SurveyListResponse
from glow_api.odk_client import ODKClient, read_public_links
from glow_api.settings import settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/surveys", tags=["surveys"])


def _known_school(db: Session, school: str) -> str:
    school_id = school.strip().upper()
    if get_school_by_odk_school_id(db, school_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown_school")
    return school_id


def _title(entry: object) -> str:
    return entry.get("title", "") if isinstance(entry, dict) else ""


@router.get("", response_model=SurveyListResponse)
def get_surveys(
    school: str = Query(...), db: Session = Depends(get_db)
) -> SurveyListResponse:
    """Every configured survey, without calling ODK (no ODK client dependency:
    building it logs in)."""
    school_id = _known_school(db, school)
    try:
        links = read_public_links()
        if not isinstance(links, dict):
            links = {}  # none, or valid JSON that is not an object
    except (OSError, ValueError):
        logger.warning("Could not read the survey links file", exc_info=True)
        links = {}
    return SurveyListResponse(
        school=school_id,
        surveys=[
            Survey(form_id=f, title=_title(links.get(f)) or f)
            for f in settings.SURVEY_FORM_IDS
        ],
    )


@router.get("/{form_id}/link", response_model=SurveyLink)
def get_survey_link(
    form_id: str,
    school: str = Query(...),
    db: Session = Depends(get_db),
    odk: ODKClient = Depends(get_odk_client),
) -> SurveyLink:
    _known_school(db, school)
    if form_id not in settings.SURVEY_FORM_IDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown_form")
    try:
        title, url = odk.get_public_form_link(form_id)
    except Exception:  # noqa: BLE001 - the client logs each fresh failure once
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "link_unavailable"
        ) from None
    return SurveyLink(form_id=form_id, title=title, url=url)
