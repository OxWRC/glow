"""Public survey links for a school. Takes only the school ID: student IDs
never reach the API (the dashboard appends them client-side)."""

import logging

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from glow_api.data import get_odk_client
from glow_api.database import get_db, get_school_by_odk_school_id
from glow_api.models import SurveyLink, SurveyLinksResponse
from glow_api.odk_client import ODKClient
from glow_api.settings import settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/surveys", tags=["surveys"])


@router.get("", response_model=SurveyLinksResponse)
def get_surveys(
    school: str = Query(...),
    db: Session = Depends(get_db),
    odk: ODKClient = Depends(get_odk_client),
) -> SurveyLinksResponse:
    school_id = school.strip().upper()
    if get_school_by_odk_school_id(db, school_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown_school")
    surveys = []
    for form_id in settings.SURVEY_FORM_IDS:
        try:
            title, url = odk.get_public_form_link(form_id)
        except Exception:
            logger.exception("Could not resolve survey link for form %s", form_id)
            continue
        surveys.append(SurveyLink(form_id=form_id, title=title, url=url))
    if settings.SURVEY_FORM_IDS and not surveys:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "surveys_unavailable")
    return SurveyLinksResponse(school=school_id, surveys=surveys)
