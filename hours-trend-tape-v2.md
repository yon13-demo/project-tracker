# v2: "Tape timeline", combining trend and composition

## The idea

Stack **one tape per month** vertically, and draw them all **on the same hours scale** (not 100%).

- **Tape length** = total hours that month, so the trend is visible by comparing lengths down the rows. That's what the boss asked for.
- **Segments inside each tape** = what the hours went to (projects or people). That's the composition the single tape showed.
- **Colors stay the same in every row**, so you can follow one project from month to month.

One chart answers both questions: *"is it going up or down?"* and *"what is it made of?"*

```
Boby Hutagalung                                   [ Jam | % ]
            0         100        200        300 jam
Jun–Sep     · tidak ada jam
Okt 2026    ██████████████████▓▓▓▓▓▓▓▓▓░░░        275.5 jam
Nov 2026 ▸  ███████▓▓▓▓▓▓┄┄┄┄┄┄                    92 jam   berjalan · s.d. 19 Nov
            └ actual ┘└ projection ┘                       proyeksi ≈138 jam
─────────────────────────────────────────────────────────────────
■ 2260301 LOreal USA   ■ 2250304 Loreal Brazil   ■ Lainnya   ■ Non-proyek
```

---

## 1. Rules for the tape timeline

**Rows**
- One row per month, oldest at the top and newest at the bottom (it reads like a log). Show the last 6 months by default, with a "Lebih lama" button above the rows.
- **Collapse consecutive empty months into one row** (`Jun–Sep · tidak ada jam`, 24px tall, muted). Never show empty full-size columns again.
- Row height is 28px for the tape plus 8px of gap. The selected month row gets the accent background (`#EEF0FF`) and a ▸ marker.

**Scale**
- All rows share one x-axis. Its max is the largest month in view, rounded up to a nice number (100 / 200 / 300 / 500…).
- Show light gridlines with values at the top: 3–4 ticks, `jam` on the last tick only.
- **[ Jam | % ] toggle**, default `Jam`:
  - `Jam` = absolute length (trend view).
  - `%` = every row stretched to 100% (compare the mix across months; this is the old single tape, repeated).

**Segments**
- Pick the **top 5 across the whole visible range**, not per month, so the colors never move between rows. Everything else goes into one grey **Lainnya** segment, and non-project hours go into a light grey **Non-proyek** segment.
- Segment order is the same in every row: largest overall first, then Lainnya, then Non-proyek, always at the end.
- If a segment is ≥ 40px wide, put its hours inside it in white, 11px. Smaller segments get no label, only a tooltip.
- One shared legend under the chart. Clicking a legend item **highlights that series** in all rows (other segments fade to 25% opacity) — the "follow one project" interaction.

**Right side of each row**
- `{hours} jam`, bold, using tabular-nums.
- Under it, the **delta vs the previous month with data**: `▲ 12%` / `▼ 67%`, shown in green or red. If you have no target, use neutral grey instead of good/bad colors.

**Current (incomplete) month — important**
- Today is 19 Nov, so a raw comparison between Nov and Okt will always show a fake drop. Don't let the trend lie:
  - Label the row `berjalan · s.d. {tanggal}`.
  - Draw a **dashed outline extension** to the projected total, where projection = `hours ÷ elapsed working days × total working days`.
    - Example: Nov 2026 has 14 of 21 working days elapsed, so 92 ÷ 14 × 21 ≈ 138.
  - Base the delta on the projection (or on hours per working day) and mark it `≈`.
- If you can't get working-day data, show the `berjalan` label only and **hide the delta** for that row.

**Interaction**
- Clicking a row selects that month and drives the detail list under the chart.
- Hovering a segment shows a tooltip: `{name} — {hours} jam · {pct}% bulan ini · {Δ} vs bulan lalu`.

---

## 2. How each tab uses it

| Tab | Rows | Segments | Detail list under it (selected month) |
|---|---|---|---|
| **Per bulan** | months | top 5 projects (+ Lainnya, Non-proyek) | projects ranked by hours |
| **Per proyek** | months | top 5 people on the project (+ Lainnya) | people ranked by hours · hari (keep the current list, it's good) |
| **Per orang** | months | top 5 projects for that person (+ Lainnya, Non-proyek) | that person's projects ranked by hours |

Replace these with it:
- **Per bulan**: the grouped "3 proyek teratas per bulan" column chart. Grouped bars show three projects side by side but hide the total and everything else.
- **Per orang**: the Jun–Nov month strip *and* the single tape. The timeline does both jobs.
- **Per proyek**: add it above the people list. Right now there's no trend at all on this tab.

**Per bulan detail list fix:** drop the multicolor stacked "people" bars inside each project row. With 8 person colors in the legend, nobody can decode them. Use one bar color per project row, and make each row **expandable** (chevron) to show its top people as a mini list.

---

## 3. Page-level cleanup

- **Hero chart (top right, Jul / Okt / Nov):** make it a **continuous** month range (Jul, Agu, Sep, Okt, Nov), with a `·` for empty months. Skipping months makes the trend misleading. Mark Nov as berjalan here too (a hatched or dashed top).
- **One month selector for the whole page.** Remove the `Jul 2026 | Okt 2026 | Nov 2026` pills on the right. The selected month comes from clicking a hero bar **or** a timeline row, and both stay in sync.
- `Nov 26: 1809.5 jam` under the big number becomes `Nov 2026 (berjalan): 1809.5 jam · proyeksi ≈2714`, if the projection is available.

---

## 4. Colors

- Use one fixed palette of 5 hues plus 2 greys. Assign hues by rank in the visible range, and keep them stable when switching months.
- Lainnya = `slate-400`, Non-proyek = `slate-200` with a subtle diagonal hatch.
- The "Manual" badge stays a badge. It must not become a segment color.
- Don't rely on color alone. Legend labels, tooltips and highlight-on-click carry the meaning.

---

## 5. Data shape

```ts
type MonthRow = {
  month: string;              // "2026-11"
  totalHours: number;         // 92
  isRunning: boolean;         // true for current month
  elapsedWorkDays?: number;   // 14
  totalWorkDays?: number;     // 21
  segments: {
    key: string;              // project code, person id, "lainnya", "non_proyek"
    label: string;
    hours: number;
  }[];
};

// Top-5 selection (do it once over all rows in view, not per row):
// 1. sum hours per key across visible months
// 2. take top 5 (excluding non-project) → stable color index 0..4
// 3. everything else in each row → "lainnya"
```

---

## 6. Edge cases

| Case | Behavior |
|---|---|
| Only one month has data | Still draw it on the shared scale and hide the delta. The collapsed empty rows make the gap obvious. |
| One month is 10× the others | Keep the linear scale, because it's honest. Small months still show their total in the label on the right. |
| ≤ 5 series overall | No Lainnya segment |
| Person/project appears in only one month | Still gets a stable color if it's in the top 5. Otherwise it goes into Lainnya. |
| User switches to `%` | Delta column shows the mix shift of the highlighted series (`LOreal USA 55% ▼ from 70%`), or hides if nothing is highlighted |

## 7. Acceptance criteria

- [ ] You can read the trend (tape lengths and deltas) and the composition (segments) without leaving the chart.
- [ ] A project keeps the same color in every row and every tab.
- [ ] The current month is visibly marked as incomplete, and no unmarked "drop" appears because of it.
- [ ] No full-size empty month appears anywhere on the page, and months are always continuous.
- [ ] There's exactly one month selector on the page, and the hero chart and the timeline stay in sync.
- [ ] No more than 7 colors are on screen at once (5 hues + 2 greys).
