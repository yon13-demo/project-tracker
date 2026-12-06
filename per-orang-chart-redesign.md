# Redesign: "Per orang" hours view

## TL;DR

Drop the 3-column stacked bar chart. It takes most of the card and tells you less than the list under it. Replace it with:

1. **A summary header** that gives the total hours and the number of projects (plus utilization, if you know capacity).
2. **One full-width composition strip** that shows how the month splits across projects.
3. **The ranked project list** you already have, with small fixes. It's the best part of the current screen.
4. **A compact month trend** built into the month selector, in place of giant empty columns.

---

## What's wrong with the current chart

| Problem | Why it hurts |
|---|---|
| 2 of 3 columns are empty ("0") but get the same space as the month with data | About 65% of the chart area shows nothing |
| One thin stacked bar where one project is 93% | The other 4 segments are 1–3 px slivers you can't read or hover |
| The legend is separate from the bars, and only color links them | You have to look back and forth; it doesn't work for color-blind users |
| The stacked bar repeats the list below it | The same data is shown twice, and the worse version comes first |
| The months are Jul / Okt / Nov, which skips Aug and Sep | It reads like a timeline but isn't one, so the gaps are misleading |
| The month picker (top right) and the highlighted column both pick the month | Two controls do one job |
| "Training" gets a project-style color | Non-project time looks like just another project |

---

## Target layout

```
┌──────────────────────────────────────────────────────────────────────┐
│ [Per bulan] [Per proyek] [Per orang]                                 │
│ [ Ketik nama karyawan…                                             ] │
├──────────────────────────────────────────────────────────────────────┤
│ Asifa Ihya Nurdina                                                   │
│                                                                      │
│  ‹  Jun   Jul   Agu   Sep  [Okt]  Nov  ›      ← month strip (§4)     │
│     ▁     ▂     ·     ·    █     ·            ← mini bars = total hrs │
│     8     41    —     —    123   —                                   │
├──────────────────────────────────────────────────────────────────────┤
│ Oktober 2026                                                         │
│ 123 jam  ·  5 aktivitas  ·  70% dari kapasitas (176 jam)   (§1)      │
│                                                                      │
│ ████████████████████████████████████████████████▌▌▌▌   (§2)          │
│ 2260301 LOreal USA 93%                     Lainnya 7%                │
├──────────────────────────────────────────────────────────────────────┤
│ PROYEK                                                     (§3)      │
│ 2260301  LOreal USA_Florence 2x20T (CaPEX)   ██████████  114.5 · 93% │
│ 2250304  Loreal Brazil_20T Aminolat Skid     ▏            2 · 2%     │
│ 2260801  Henkel_ lms ts ap small mixer       ▏            2 · 2%     │
│ 2251207  Loreal Suzhou_2.5T Non-ATEX Skin…   ▏          1.5 · 1%     │
│ NON-PROYEK                                                           │
│ Training                                     ▏            3 · 2%     │
└──────────────────────────────────────────────────────────────────────┘
```

---

## §1 Summary header

- Line 1: **month name** (e.g. `Oktober 2026`).
- Line 2, as inline stats: `{total} jam · {n} aktivitas · {util}% dari kapasitas ({cap} jam)`.
  - Capacity = working days × 8. For example, Okt 2026 has 22 working days, so 176 jam (adjust for holidays and leave).
  - If you have no capacity data, **leave out the utilization stat** rather than guessing.
- Make the total the biggest number on the card (about 24–28px, semibold). It's the first thing people want to know.

## §2 Composition strip (replaces the stacked column)

- One **horizontal** 100% stacked bar, **full card width**, 12–16px tall, 4px radius.
- Rules for each segment:
  - Draw each project as its own segment.
  - **Merge segments under 5% into one grey "Lainnya" segment** so slivers don't appear. Hovering it lists what's inside.
  - Use a 1px white gap between segments.
- Direct labels go **under** the strip and are left-aligned to the start of each segment. Only label segments ≥ 15% wide, plus "Lainnya". No separate legend.
- Tooltip on hover: `{code} {name} — {hours} jam ({pct}%)`.
- Clicking a segment scrolls to that row in §3 and highlights it.

> Why horizontal: names and percentages read left to right, it uses the card's full width, and one strip shows a part-to-whole split better than a tall thin column.

## §3 Ranked list (keep it, with these fixes)

- **Split it into two groups:** `PROYEK` first, then `NON-PROYEK` (Training, Cuti, Meeting internal, etc.). Group headers are small caps and muted.
- Sort by hours, descending, within each group.
- Columns: `code chip` · `name (truncate + tooltip)` · `bar` · **`hours` (primary, tabular-nums) · `pct` (muted)**.
  - Put hours first, because hours are what gets billed. The current UI puts % first.
- Scale the bar against **the person's total for the month**, as it is now. Keep it honest and don't stretch the small ones.
- Colors: **projects use one accent color (the brand blue) in the list.** The strip in §2 is where the per-project colors go. Non-project rows use neutral grey.
  - Five rainbow bars where four are 2px dots add noise, not information.
- Row height ≥ 40px. The whole row is clickable and opens the project detail (or switches to the "Per proyek" view filtered to that project).

## §4 Month strip (replaces the month pills and the 3 big columns)

- A **continuous** run of months (the last 6 by default; the arrows page backward and forward). Never skip months.
- Each month cell shows a mini bar (max 32px tall, scaled to the highest month in view) plus the total hours under it.
  - A month with 0 hours shows `—` and a dot, not a tall empty panel.
- The selected month gets the accent background, and it's the **only** month selector on the screen. Remove the separate top-right pills.
- Default selection: the latest month with data, or the current month if it has data.

---

## Edge cases

| Case | Behavior |
|---|---|
| The person has no hours in any month in view | Hide §2 and §3 and show the empty state "Belum ada jam tercatat untuk {nama} di periode ini." |
| Only one activity in the month | Strip is 100% in one color, list has one row (no "Lainnya") |
| Everything is < 5% except one item | Strip = main project + "Lainnya"; the list still shows every row |
| Very long project names | Truncate with an ellipsis at 1 line and show the full name in a tooltip |
| Decimal hours | Show up to 1 decimal (`114.5`) and drop `.0` |
| Percentages that don't add to 100 after rounding | Use largest-remainder rounding so they add up to exactly 100 |

## Data shape (expected)

```ts
type PersonMonth = {
  month: string;            // "2026-10"
  totalHours: number;       // 123
  capacityHours?: number;   // 176 (optional)
  items: {
    code?: string;          // "2260301" (undefined for non-project)
    name: string;           // "LOreal USA_Florence 2x20T(CaPEX)"
    kind: "project" | "non_project";
    hours: number;          // 114.5
  }[];
};
// The month strip needs: { month, totalHours }[] for the visible range.
```

## Acceptance criteria

- [ ] No chart area is used up by an empty month; empty months are about 40px wide or less.
- [ ] No visible segment in the composition strip is narrower than about 5% of its width.
- [ ] Every number on screen can be read without a legend.
- [ ] Only one control selects the month.
- [ ] Non-project time is grey and listed separately from projects.
- [ ] Hours appear before % in the list, and all numbers use `font-variant-numeric: tabular-nums`.
- [ ] Contrast is AA for all text, and the bars don't rely on color alone (the labels carry the meaning).
