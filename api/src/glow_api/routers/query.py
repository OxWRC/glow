"""Period-oriented multi-variable query endpoint."""

import time
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Header, Response, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

from glow_api import request_context
from glow_api.auth import get_optional_school_user
from glow_api.canonical_query import normalize_query
from glow_api.query_execution import execute_query, compute_query_etag
from glow_api.counts_store import CountsStore, get_counts_store
from glow_api.data import DataFrameWithWhitelists
from glow_api.database import get_db
from glow_api.raw_counts import floored_period_counts
from glow_api.settings import settings
from glow_api.models import CountsResponse, VintageStatus
from glow_api.vintages import (
    get_current_vintage_frame,
    get_vintages_dir,
    get_vintage_status,
)
from sqlalchemy.orm import Session

router = APIRouter(prefix="/query", tags=["query"])

# Use HTTPBearer with auto_error=False to make auth optional for dataset-scoped queries
security = HTTPBearer(auto_error=False)


@router.get("", response_model=None, include_in_schema=False)
@router.get("/", response_model=None)
def query_get(
    response: Response,
    v: list[str] = Query(default=[], description="Variable names (repeatable)"),
    d: list[str] = Query(default=[], description="Dimension names (repeatable)"),
    variable_prefix: list[str] = Query(
        default=[], description="Variable prefixes (repeatable)"
    ),
    school_id: Optional[int] = Query(
        None, description="School ID to query (required; the caller must hold it)"
    ),
    if_none_match: Optional[str] = Header(None, alias="If-None-Match"),
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
    db: Session = Depends(get_db),
    dfwl: DataFrameWithWhitelists = Depends(get_current_vintage_frame),
) -> dict:
    """Execute a new period-oriented multi-variable query.

    This endpoint supports:
    - School-scoped queries only: sign in (401 otherwise) and give a
      school_id you hold (403 otherwise). There are no dataset-wide or
      anonymous queries, in demo mode either.
    - Variable selection via repeated 'v' params or 'variable_prefix' params
    - Dimension selection via repeated 'd' params
    - Period-organized results with independent suppression per period
    - ETag-based caching with If-None-Match support

    Returns:
        NewQueryResponse with period-organized multi-variable results
    """
    if school_id is None:
        # No dataset-wide queries, demo included: sign in and name a school.
        signed_in = credentials is not None
        request_context.record_event(
            "auth_assessed",
            outcome="no_school" if signed_in else "no_credentials",
            success=False,
            school_id=None,
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN
            if signed_in
            else status.HTTP_401_UNAUTHORIZED,
            detail="Queries need a school_id" if signed_in else "Sign in to query data",
        )
    _user, school = get_optional_school_user(credentials, db, school_id)

    # Filter data to this school, joining on the raw ODK "school" value
    # (odk_school_id), not the admin-facing display name. A school not
    # yet linked to ODK data (odk_school_id is None) matches nothing.
    df = dfwl.df
    if "school" in df.columns and school.odk_school_id is not None:
        df = df[df["school"] == school.odk_school_id]
    else:
        df = df.iloc[0:0]  # no data loaded yet, or school not linked to ODK data
    school_name = school.odk_school_id

    # Normalize query parameters
    canonical = normalize_query(
        school_id=school_id,
        v=v,
        d=d,
        variable_prefix=variable_prefix,
    )

    # Get dataset version for ETag
    dataset_version = dfwl.metadata.get("_etag", "unknown")

    # Compute ETag
    etag = compute_query_etag(
        query=canonical,
        dataset_version=dataset_version,
        api_version=settings.APP_VERSION,
    )

    # Check If-None-Match
    if if_none_match and if_none_match == etag:
        # Data hasn't changed
        request_context.record_event(
            "query_executed", etag_matched=True, computed=False
        )
        response.status_code = status.HTTP_304_NOT_MODIFIED
        return {}

    # Set ETag header
    response.headers["ETag"] = etag

    # Data should already be normalized with period_id column from DataStore
    # But verify it exists
    if "period_id" not in df.columns:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Data normalization error: period_id column missing",
        )

    # Get numerical whitelist and observed periods from pre-computed metadata
    numerical_whitelist = dfwl.numerical_whitelist
    observed_periods = dfwl.observed_periods.get(school_name, [])

    # Get form metadata for version compatibility
    form_metadata = dfwl.metadata

    # Execute query
    _t0 = time.perf_counter()
    result = execute_query(
        df=df,
        query=canonical,
        numerical_whitelist=numerical_whitelist,
        observed_periods=observed_periods,
        min_n=settings.MIN_N,
        form_metadata=form_metadata,
    )
    request_context.record_event(
        "query_executed",
        etag_matched=False,
        computed=True,
        duration_s=round(time.perf_counter() - _t0, 4),
        input_rows=len(df),
        periods_returned=len(result.get("periods", [])),
        variables_returned=len(result.get("variables", [])),
    )

    return result


@router.get("/vintage", response_model=VintageStatus)
def query_vintage_status(root: Path = Depends(get_vintages_dir)) -> VintageStatus:
    """Whether any data has been published (a vintage cut) yet.

    Lets the dashboard show a "waiting for data" state instead of probing
    /dimensions or /query for their 503. Public, like dataset-scoped /query:
    it reveals only that a cut happened and when.
    """
    return get_vintage_status(root)


@router.get("/counts", response_model=CountsResponse)
def query_counts(
    school_id: Optional[int] = Query(
        None, description="Optional school ID for school-scoped counts"
    ),
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
    db: Session = Depends(get_db),
    counts: CountsStore = Depends(get_counts_store),
) -> dict:
    """Live, un-pinned record counts per period - NOT suppressed output.

    Deliberately reads live data, not the pinned vintage: gives visibility
    into collection progress between vintage cuts. Floored at the same
    min_n as /query's own suppression, so it can't be used as a sharper
    timing oracle than /query's live `n` already is. School-filtered when
    authenticated for a school; otherwise dataset-wide and public (tallies
    only - unlike /query, which has no dataset-wide or anonymous answers).
    """
    df = counts.frame()

    if school_id is not None:
        _user, school = get_optional_school_user(credentials, db, school_id)
        if "school" in df.columns and school.odk_school_id is not None:
            df = df[df["school"] == school.odk_school_id]
        else:
            df = df.iloc[0:0]

    return {"counts": floored_period_counts(df, settings.MIN_N)}
