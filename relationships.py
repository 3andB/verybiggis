"""Exact cross-topic statistics for the context package, so SubQ interprets numbers it is given
instead of attempting arithmetic over 3,144 rows: Spearman correlations between headline indicators
(national and by Census region) and median-split quadrant counts."""
from itertools import combinations

# (column in CountyHealth.data, short name used in the package, higher = worse?)
HEADLINE = [
    ("shortage", "gap", True), ("providers", "pcp10k", False), ("drive", "er_mi", True),
    ("uninsured", "unins", True), ("share65", "pct65", None), ("svi", "svi", True),
    ("econDistress", "distress", True), ("unemployment", "unemp", True), ("income", "medinc", False),
    ("poverty_acs", "pov100", True), ("pop_change", "popchg", False),
    ("housingPressure", "pressure", True), ("housingBurden", "rentburden", True), ("homeValue", "homeval", None),
    ("hpiGrowth5", "hpi5", None),
    ("energyTransition", "transition", None), ("cleanShare", "clean", None), ("energyPer1k", "en_mw1k", None),
    ("envBurden", "env", True), ("toxicLbsPer1k", "tri_lbs1k", True),
]

REGIONS = {  # Census regions by state FIPS
    "Northeast": "09 23 25 33 44 50 34 36 42",
    "Midwest": "17 18 26 39 55 19 20 27 29 31 38 46",
    "South": "10 11 12 13 24 37 45 51 54 01 21 28 47 05 22 40 48",
    "West": "04 08 16 30 32 35 49 56 02 06 15 41 53",
}
STATE_REGION = {st: r for r, sts in REGIONS.items() for st in sts.split()}


def _ranks(values):
    order = sorted(range(len(values)), key=lambda i: values[i])
    ranks = [0.0] * len(values)
    i = 0
    while i < len(order):  # average ranks for ties
        j = i
        while j + 1 < len(order) and values[order[j + 1]] == values[order[i]]:
            j += 1
        for k in range(i, j + 1):
            ranks[order[k]] = (i + j) / 2
        i = j + 1
    return ranks


def spearman(xs, ys):
    pairs = [(x, y) for x, y in zip(xs, ys) if x is not None and y is not None]
    n = len(pairs)
    if n < 20:
        return None, n
    rx, ry = _ranks([p[0] for p in pairs]), _ranks([p[1] for p in pairs])
    mx, my = sum(rx) / n, sum(ry) / n
    cov = sum((a - mx) * (b - my) for a, b in zip(rx, ry))
    vx = sum((a - mx) ** 2 for a in rx) ** 0.5
    vy = sum((b - my) ** 2 for b in ry) ** 0.5
    return (round(cov / (vx * vy), 3) if vx and vy else None), n


def _median(vals):
    v = sorted(vals)
    n = len(v)
    return (v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2) if n else None


def build_section(rows, overall="national"):
    """rows: [(fips, data dict)] -> (csv text, row count). `overall` names the all-rows scope."""
    cols = [(c, short) for c, short, _ in HEADLINE if any(d.get(c) is not None for _, d in rows)]
    lines = ["pair,scope,spearman_rho,n_counties,hi_hi,hi_lo,lo_hi,lo_lo"]
    for (a, sa), (b, sb) in combinations(cols, 2):
        for scope in ["national", *REGIONS]:
            sub = rows if scope == "national" else [r for r in rows if STATE_REGION.get(r[0][:2]) == scope]
            xs, ys = [d.get(a) for _, d in sub], [d.get(b) for _, d in sub]
            rho, n = spearman(xs, ys)
            if rho is None:
                continue
            quad = ""
            if scope == "national":
                both = [(x, y) for x, y in zip(xs, ys) if x is not None and y is not None]
                mx, my = _median([p[0] for p in both]), _median([p[1] for p in both])
                q = [sum(1 for x, y in both if (x > mx) == hx and (y > my) == hy)
                     for hx, hy in ((True, True), (True, False), (False, True), (False, False))]
                quad = ",".join(map(str, q))
            lines.append(f"{sa}~{sb},{overall if scope == 'national' else scope},{rho},{n},{quad or ',,,'}")
    return "\n".join(lines), len(lines) - 1


LEGEND = ("relationships: Spearman rank correlation between two county indicators (column names as in the counties "
          "table), nationally and within each Census region; -1..1, |rho| < 0.1 negligible, 0.1-0.3 weak, 0.3-0.5 "
          "moderate, > 0.5 strong. National rows also count counties above/below the national median on each: "
          "hi_hi = above on both, hi_lo = above on the first only, lo_hi = above on the second only, lo_lo = below on "
          "both. These describe association across counties, not cause and effect.")
