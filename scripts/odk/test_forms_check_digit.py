import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

FORMS = sorted((Path(__file__).parents[2] / "odk-forms").glob("*.xml"))
NS = {"h": "http://www.w3.org/1999/xhtml", "x": "http://www.w3.org/2002/xforms"}
JR = "{http://openrosa.org/javarosa}"


@pytest.mark.parametrize("form", FORMS, ids=lambda p: p.name)
def test_forms_have_check_constraint(form):
    root = ET.parse(form).getroot()  # also asserts the form parses as XML
    binds = {b.get("nodeset"): b for b in root.iter("{%s}bind" % NS["x"])}
    data = root.find(".//x:instance/x:data", NS)
    children = [c.tag.split("}")[-1] for c in data]
    for name, min_len, max_len in (("uid", 6, 9), ("school", 4, 4)):
        b = binds[f"/data/{name}"]
        assert b.get("required") == "true()"
        assert f"/data/{name}_p{max_len}" in b.get("constraint")
        assert f"{{{min_len},{max_len}}}" in b.get("constraint")
        assert b.get(JR + "constraintMsg")
        assert f"{name}_p{max_len + 1}" not in children
        for i in range(1, max_len + 1):
            assert f"{name}_p{i}" in children
            assert binds[f"/data/{name}_p{i}"].get("calculate")
