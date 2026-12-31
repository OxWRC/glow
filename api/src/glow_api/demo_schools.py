"""Demo school names, keyed by the school ID the demo seed data carries.

Generated from data/mock_seed/school_plans.csv with the IDs
scripts/odk/transform_mock_data.py assigns (scripts/odk/test_demo_schools.py
checks they still match).
"""

DEMO_SCHOOLS = {
    "IDBZ": "Beahanberg High School",
    "U4MV": "Beulaton Studio School",
    "7PKM": "Boyerberg Grammar School",
    "VBUG": "Brainfurt College",
    "1MGK": "East Kerry Community School",
    "L42Y": "Eulaliaberg Free School",
    "9SJV": "Hoegerberg High School",
    "G2O0": "Howeside Free School",
    "93A7": "Kihnside Comprehensive",
    "353O": "Lake Clifton Comprehensive",
    "FUXL": "Lake Marceloview Grammar School",
    "MDW4": "Leonardofurt College",
    "B53Y": "Ratkechester Academy",
    "GCMX": "Shirelyfort Academy of Arts",
    "ZJZC": "South Ericmouth Community School",
    "M8EL": "South Hana Academy of Arts",
    "R9DI": "South Lia Secondary School",
    "HF6A": "West Angel Studio School",
    "NIRL": "West Valentine Secondary School",
    "R20Z": "Wintheisershire Academy",
}


def _legacy() -> dict[str, str]:
    # shortcut: the committed dev-seed.dump still carries uppercased names, drop
    # this lookup once it is regenerated with school IDs.
    return {n.upper(): n for n in DEMO_SCHOOLS.values()}


def is_demo_school(code: str) -> bool:
    return code in DEMO_SCHOOLS or code in _legacy()


def demo_school_name(code: str) -> str:
    """Human name for a demo school code; others keep the code."""
    return DEMO_SCHOOLS.get(code) or _legacy().get(code, code)
