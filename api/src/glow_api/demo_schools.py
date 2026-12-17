"""Demo school names, keyed by the school ID the demo seed data carries.

Generated from data/mock_seed/school_plans.csv with the IDs
scripts/odk/transform_mock_data.py assigns (scripts/odk/test_demo_schools.py
checks they still match).
"""

DEMO_SCHOOLS = {
    "IDBGF7": "Beahanberg High School",
    "U4MGMG": "Beulaton Studio School",
    "7PKGP9": "Boyerberg Grammar School",
    "VBUGX4": "Brainfurt College",
    "1MGLIU": "East Kerry Community School",
    "L42CK9": "Eulaliaberg Free School",
    "9SJ4X3": "Hoegerberg High School",
    "G2OQ7Q": "Howeside Free School",
    "93AKGL": "Kihnside Comprehensive",
    "353W3W": "Lake Clifton Comprehensive",
    "FUXNWX": "Lake Marceloview Grammar School",
    "MDWPNE": "Leonardofurt College",
    "B53ZKQ": "Ratkechester Academy",
    "GCM04D": "Shirelyfort Academy of Arts",
    "ZJZBEB": "South Ericmouth Community School",
    "M8E9JA": "South Hana Academy of Arts",
    "R9DDJH": "South Lia Secondary School",
    "HF6ULM": "West Angel Studio School",
    "NIRWMH": "West Valentine Secondary School",
    "R202UX": "Wintheisershire Academy",
}


def demo_school_name(code: str) -> str:
    """Human name for a demo data school code; unknown codes keep the code."""
    # shortcut: the committed dev-seed.dump still carries uppercased names, drop
    # this lookup once it is regenerated with school IDs.
    legacy = {n.upper(): n for n in DEMO_SCHOOLS.values()}
    return DEMO_SCHOOLS.get(code) or legacy.get(code, code)
