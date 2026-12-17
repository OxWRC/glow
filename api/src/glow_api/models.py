import re
from enum import Enum
from typing import Any, Literal, Optional, Union

from pydantic import AwareDatetime, BaseModel, Field, RootModel, field_validator

from glow_api.database import normalise_email

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def validate_email(value: str) -> str:
    """Return the normalised email, or raise ValueError if it is not valid."""
    email = normalise_email(value)
    if email is None or not _EMAIL_RE.match(email):
        raise ValueError("invalid email address")
    return email


class SuppressionCode(str, Enum):
    SMALL_N = "<5"


class Token(BaseModel):
    access_token: str
    token_type: str


class TokenData(BaseModel):
    username: Optional[str] = None


class UserCreate(BaseModel):
    email: str
    school_ids: list[int] = Field(default_factory=list)
    is_admin: bool = False

    _normalise_email = field_validator("email")(validate_email)


class UserRead(BaseModel):
    id: int
    username: str
    school_ids: list[int] = Field(default_factory=list)
    school_names: list[str] = Field(default_factory=list)
    is_active: bool
    is_admin: bool = False
    email: Optional[str] = None
    model_config = {"from_attributes": True}


class UserUpdate(BaseModel):
    school_ids: Optional[list[int]] = None
    is_active: Optional[bool] = None
    is_admin: Optional[bool] = None


class SchoolCreate(BaseModel):
    name: str
    size: Optional[str] = None
    category: Optional[str] = None
    model_config = {"extra": "forbid"}


class SchoolRead(BaseModel):
    id: int
    name: str
    size: Optional[str] = None
    category: Optional[str] = None
    odk_school_id: Optional[str] = None
    geographical_neighbor_ids: list[int] = Field(default_factory=list)
    statistical_neighbor_ids: list[int] = Field(default_factory=list)
    model_config = {"from_attributes": True}


class SchoolListResponse(RootModel[list[SchoolRead]]):
    """List of schools response wrapper for OpenAPI examples."""

    pass


class SchoolUpdate(BaseModel):
    name: Optional[str] = None
    size: Optional[str] = None
    category: Optional[str] = None
    geographical_neighbor_ids: Optional[list[int]] = None
    statistical_neighbor_ids: Optional[list[int]] = None
    model_config = {"extra": "forbid"}


# ---------------------------------------------------------------------------
# /me endpoint models
# ---------------------------------------------------------------------------


class SchoolSummary(BaseModel):
    """Summary of a school for the /me endpoint."""

    id: int
    name: str


class MeAnonymous(BaseModel):
    """Response for /me when no valid token is provided."""

    kind: Literal["anonymous"] = "anonymous"


class MeAuthenticated(BaseModel):
    """Response for /me when a valid token is provided."""

    kind: Literal["authenticated"] = "authenticated"
    id: int
    username: str
    is_admin: bool
    email: Optional[str] = None
    schools: list[SchoolSummary]


MeResponse = Union[MeAnonymous, MeAuthenticated]


# ---------------------------------------------------------------------------
# /dimensions endpoint models
# ---------------------------------------------------------------------------


class DimensionDefinition(BaseModel):
    """Definition of a single dimension."""

    key: str
    type: Literal["string", "number"]


class VariableDefinition(BaseModel):
    """Definition of a single variable."""

    key: str
    raw_key: Optional[str] = None
    form_id: Optional[str] = None


class DimensionsResponse(BaseModel):
    """Response for /dimensions endpoint."""

    school_id: Optional[int] = None
    variables: list[VariableDefinition]
    dimensions: list[DimensionDefinition]


# ---------------------------------------------------------------------------
# New Period-Based Query Models
# ---------------------------------------------------------------------------


class CanonicalQuery(BaseModel):
    """Normalized internal form of a query request.

    Used for response echoes, deterministic behavior, and ETag generation.
    All lists are sorted and deduped.
    """

    school_id: Optional[int] = None
    variables: list[str] = Field(default_factory=list)  # Sorted, deduped
    dimensions: list[str] = Field(default_factory=list)  # Sorted, deduped
    variable_prefixes: list[str] = Field(default_factory=list)  # Sorted, deduped


class PeriodSliceCell(BaseModel):
    """A single cell in a period slice result."""

    mean: Optional[float] = None
    n: int
    # Dynamic coordinate fields based on requested dimensions
    model_config = {"extra": "allow"}


class PeriodSlice(BaseModel):
    """Results or suppression metadata for a single variable within a period."""

    suppressed: bool = False
    suppression_reason: Optional[Literal["small-n", "incompatible-version"]] = None
    notes: list[Literal["values-rescaled"]] = Field(default_factory=list)
    question_versions: Optional[dict[str, int]] = None  # version -> count
    cells: Optional[list[PeriodSliceCell]] = None


class VariableSlice(BaseModel):
    """Results for a single variable across periods."""

    variable: str
    # period_id -> PeriodSlice (missing keys mean not collected/not applicable)
    periods: dict[str, PeriodSlice]


class NewQueryResponse(BaseModel):
    """New period-oriented multi-variable query response.

    Replaces the old wave-first, neighbor-oriented QueryResponse.
    """

    query: CanonicalQuery  # Echo of the normalized request
    dimensions: list[str]  # Ordered list of requested dimension keys
    periods: list[str]  # Observed period IDs in chronological order
    variables: list[VariableSlice]  # One per requested variable


# ---------------------------------------------------------------------------
# Error Response Models
# ---------------------------------------------------------------------------


class ErrorDetailResponse(BaseModel):
    """Standard error response format for API errors."""

    detail: str


class DemoSchool(BaseModel):
    id: int
    name: str


class DemoInfo(BaseModel):
    schools: list[DemoSchool]


class ApiKeyCreate(BaseModel):
    email: str
    name: Optional[str] = Field(None, max_length=100)
    notes: Optional[str] = Field(None, max_length=1000)
    # None: the key never expires. Counted from issue, not from claim.
    expires_in_days: Optional[int] = Field(None, gt=0, le=365)

    _normalise_email = field_validator("email")(validate_email)


class ApiKeyRead(BaseModel):
    id: int
    email: Optional[str] = None
    name: Optional[str] = None
    notes: Optional[str] = None
    status: Literal["unclaimed", "active", "expired", "revoked"]
    short_code: Optional[str] = None  # Null until claimed
    created_by: Optional[str] = None
    created_at: AwareDatetime
    claimed_at: Optional[AwareDatetime] = None
    expires_at: Optional[AwareDatetime] = None
    revoked_at: Optional[AwareDatetime] = None
    last_used_at: Optional[AwareDatetime] = None
    use_count: int


class ApiKeyClaim(BaseModel):
    token: str


class ApiKeyClaimed(BaseModel):
    """Claim response - the only time the raw key is ever returned."""

    key: str
    expires_at: Optional[AwareDatetime] = None


class VintageRead(BaseModel):
    prefix: str
    created_at: AwareDatetime
    dataset_version: str
    row_count: int
    created_by_username: Optional[str] = None


class StudentIdPrefixCreated(BaseModel):
    prefix: str
    odk_school_id: str


class Survey(BaseModel):
    form_id: str
    title: str


class SurveyListResponse(BaseModel):
    school: str
    surveys: list[Survey]


class SurveyLink(BaseModel):
    form_id: str
    title: str
    url: str


class UnknownSchool(BaseModel):
    odk_school_id: str
    count: int


class UnknownSchoolsResponse(BaseModel):
    """Submissions dropped for naming a school with no School row. Counts are
    rows, never students; no student IDs appear."""

    total: int
    schools: list[UnknownSchool]


class AuditEventRead(BaseModel):
    id: int
    ts: AwareDatetime
    actor: str
    action: str
    status_code: Optional[int] = None
    details: Optional[dict[str, Any]] = None
    model_config = {"from_attributes": True}


class VintageStatus(BaseModel):
    """Whether any vintage has been cut yet - what /query and /export read."""

    available: bool
    created_at: Optional[AwareDatetime] = None


class CountsResponse(BaseModel):
    """Distinct students per period; None where below min_n."""

    counts: dict[str, Optional[int]]


class ExportResponse(BaseModel):
    dataset_version: str
    rules_sha256: str
    min_n: int
    generated_at: AwareDatetime
    suppressed: bool
    suppressed_periods: list[str] = Field(default_factory=list)
    coarsening: dict[str, int]
    rows: list[dict[str, Any]]


class RawExportResponse(BaseModel):
    """Demo-only: the unredacted frame /export is built from."""

    dataset_version: str
    generated_at: AwareDatetime
    rows: list[dict[str, Any]]
