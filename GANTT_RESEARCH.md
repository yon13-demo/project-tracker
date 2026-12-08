# Gantt research: what DHTMLX Gantt does, and what Project Hours can take from it

Studied 2 Dec 2026, for the Project Hours Explorer (`/proyek`, PROJECT_HOURS_DASHBOARD.md). This is a list of resources, not a build plan: the open questions in §7 decide what gets built.

**Sources read**
- Guide *Auto Scheduling* (docs.dhtmlx.com/gantt/guides/auto-scheduling/), the whole page.
- The demo index: 76 demos. 30 of them were opened and their source code scanned (plugins, config, API calls, the authors' comments). Screenshots taken of: Enterprise, Big dataset, Gantt + Scheduler sync, Health indicators, Progress line, S-curve, Baselines and recovery.

**Licence**: auto scheduling, critical path, resources, grouping and export are in DHTMLX's **PRO** edition (paid). The free edition (Community) is **MIT** (corrected 3 Dec 2026; it was GPL before). As with Talmo, we take the *ideas* and write our own React code; we don't copy their code.

**3 Dec 2026, management briefing**: all 57 demos and 5 GitHub repos read again, with the Community vs PRO table and prices (PRO Individual US$799 for 1 developer, Commercial US$1,599 for 5 developers, both for 1 application, perpetual, 1 year support). Recommendation given to management: a 30-day PRO trial on the planner's Gantt (step 6c) with one live project, then Individual if it passes. Published as the artifact "Gantt options for Project Hours" (https://claude.ai/artifact/Jtjwd2amPNsarfarjYzWxW).

---

## 1. Auto scheduling: how it works

**The idea**: tasks are joined by dependency links. Change one task's dates and every task linked after it moves too, so a schedule is kept by relations, not by typing every date.

### 1.1 Building blocks

| Concept | Meaning |
|---|---|
| **Link types** | finish→start (B starts when A ends, the usual one), start→start, finish→finish, start→finish |
| **Lag / lead** | `link.lag`: a positive number = wait N days after A; negative (lead) = B overlaps A by N days |
| **Forward planning** (default) | from `project_start`: every task as **soon** as possible |
| **Backward planning** | `schedule_from_end` + `project_end`: every task as **late** as possible, the last one ends on the deadline |
| **Constraints** (8) | As soon as possible · As late as possible · Start no earlier than · Start no later than · Finish no earlier than · Finish no later than · Must start on · Must finish on |
| **Independent task** | has no links (nor its parents): ASAP puts it on the project start (strict) or leaves it on its own date |
| **Strict mode** | `gap_behavior: "compress"`: always pull tasks to the earliest date, closing gaps. Default only moves a task when a link is broken |
| **Completed tasks** | `use_progress: true`: tasks at 100 % are left out of scheduling and of the critical path |
| **Manual tasks** | `task.auto_scheduling = false` or "inactive" tasks/links: stay on the chart, ignored by the scheduler |
| **Working time** | `work_time` + calendars: durations count working days only; per-resource calendars and holidays (demo *Work calendars*) |

Moving a task by hand gives it a constraint automatically ("start no earlier than" the new date, or "finish no later than" when planning backward), the same as MS Project. Since v9.1 the constraints can be drawn on the chart (`show_constraints`).

### 1.2 Conflicts and loops

- A link can demand a date that breaks a constraint. Modes: **keep** the constraint (default), **adjust** it, or **prompt** the user with four remedies: move the constraint date · deactivate the link · remove the constraint · keep it. Unmet links are drawn dashed red.
- Circular links are found (`findCycles`, `isCircularLink`) and reported instead of looping.

### 1.3 The scheduling API (v10.1)

| Method | Changes the chart? | Use |
|---|---|---|
| `preview(changes)` | no | "What happens if…": the dates that would move, new conflicts and loops, project finish before → after |
| `analyze()` | no | slack (free and total) and the critical path of the current schedule |
| `solve()` | yes | recalculate everything, return the moved dates |
| `apply(changes)` | yes | write a change set as one undo step, then optionally solve |

They also run on a server (Node build) to **check a save before writing it**. For load levelling and staffing, a separate "scheduling provider" is needed.

### 1.4 What the engine is underneath

A classic **critical path method (CPM)**: a forward pass gives the earliest start/finish of each task from its links, a backward pass the latest. Latest − earliest = **slack**. Tasks with zero slack form the **critical path**: any slip there moves the project finish. With working calendars the days are counted on working time. For our size (20 projects × 8 work types = 160 rows at most) this is a few milliseconds in TypeScript or SQL. No library is needed.

---

## 2. What auto scheduling can mean for Project Hours

The workbook and MS Project stay the master (PROJECT_HOURS_DASHBOARD.md §1), so in Weave scheduling is a **forecast**, not an editor:

| Use | How | Data we have / need |
|---|---|---|
| **Forecast finish per work type** | From the reference date, remaining hours ÷ the hours the PIC can give per day (capacity − their other work), on working days → forecast finish. Compare with the MPP finish → "+N hari" | have: allocated, used, progress, PIC, hours/day, workdays/week, MPP dates |
| **Chain inside a project** | If the 8 work types follow each other, a late type pushes the next ones (finish→start). The last type's forecast = project forecast finish | **need**: the order/links between types (Q2) |
| **Critical path and slack** | Which types decide the project finish, and how many days the others can slip | needs the links |
| **"Cek proyek baru" / "bebas mulai"** (Kapasitas sheet, phase 5) | Put a new project's hours into the PICs' free capacity: earliest start and finish, who becomes overloaded. A `preview()`, never saved | have, plus the phase-5 Planner sheet |
| **Recovery scenario** | "What if PIC X gets 4 h/day more" or "move type Y to PIC Z": recalculated live, nothing saved | have |

~~Not wanted (would make a second master): dragging bars to save new dates, adding tasks in Weave, undo/redo of plan edits.~~ **Superseded by §7 answer 1**: Weave becomes the master for the plan, so editing, links, constraints and undo are in scope.

---

## 3. The demos you named

### 3.1 Big dataset (2/76)
10,001 tasks and 7,633 links: generate 0.05 s · parse 0.66 s · render 1.63 s · total **2.33 s** (measured here). It draws only the rows and dates on screen (smart rendering) and one static background for the grid lines (`static_background`).
**For us**: we have at most 160 project × type rows and ≤ 2,000 log rows, far below the size where this matters. The lesson to keep: draw the grid as one background, not one element per day cell, and only the visible rows if we ever show every log line.

### 3.2 Gantt + Scheduler sync (3/76)
The same tasks shown twice: a **calendar** (Day / Week / Month / **Unit** view, where Unit has one column per section) above the Gantt. Change one, the other follows.
**For us**: a calendar where the columns are **PICs** (Unit view) and each block is what they logged or are planned on that day. That is our Timeline "week" view, done properly: day/week/month switch and a column per person. It reads Log Harian and the plan, edits nothing. Weave's own `work_logs` could feed it later.

---

## 4. All demos, sorted by use for Project Hours

Fit: ★★★ use soon · ★★ later / with phase 5 · ★ only with new data · ✗ not for us (editing, other frameworks, servers).

| Demo | What it shows | Fit | For us |
|---|---|---|---|
| Enterprise demo | Everything together: resources histogram, critical path, grouping, export | ★★★ | Reference layout (studied 2 Dec) |
| **Progress line** | A red line at the report date that bends left to late tasks, right to early ones; counts behind / ahead / on track | ★★★ | Expected % at ref date (from MPP window) vs real progress per type. Cheap, very telling |
| **S-curve** | Cumulative planned vs actual vs forecast, with planned %, actual %, schedule variance | ★★★ | Planned hours (allocation spread over MPP window) vs logged hours vs run-rate forecast, per project and for the portfolio |
| **Baselines and recovery** | Thin grey bar = saved plan; red = late forecast; "+7d" column; switch Contract / Current delay / Recovery | ★★★ | Baseline = MPP; forecast = §2. Our snapshots (last 10 uploads) give "plan at last month's upload" for free |
| **Health indicators** | Per row: health, impact, signal icons (blocker, decision, budget, people), deadline as met / tight / slipping, "actionable only" filter | ★★★ | Our quota alert + index + progress → met / tight / slipping. Signals would need a new input (Q4) |
| **Deadlines and task locking** | Deadline flag, the overrun part of a bar shaded red | ★★★ | MPP finish = deadline; the over-run part shaded |
| **Zoom to fit** | Zoom in/out, fit to the project's start/end, anchored on today | ★★★ | Step 1 of the agreed plan |
| **Custom tooltips** | Designed tooltip card on bars, links and date-scale cells | ★★★ | Hours, progress, plan dates, alarm |
| **Task grouping** | Same rows regrouped by owner / priority / phase without changing data | ★★★ | Group by PIC, client, status |
| **Resource swimlanes** | One lane per person, header with avatar, task count and total effort | ★★★ | Tim view: lane per PIC |
| **Export to PDF, PNG, print** | Page-setup panel, print stylesheet, fit to page | ★★★ | "Gantt for the meeting" without a paid export server: print CSS + browser PDF |
| Gantt + Scheduler sync | §3.2 | ★★ | PIC calendar view |
| Big dataset | §3.1 | ★★ | Rendering lessons only |
| **Critical path and slack** | Critical chain highlighted, dashed bar after each task = its float | ★★ | Needs links (Q2) |
| **Schedule direction** | Forward from start vs backward from deadline; dependency-only vs constraints | ★★ | "Latest start to still make the MPP finish" per type |
| **Team planner** | Workload cards per person, red when overbooked (peak hours on busiest day) | ★★ | Kapasitas: who is overbooked next 4 weeks |
| **Work and material resources** | One capacity panel for people and equipment, a day cell red over the limit, live bottleneck | ★★ | PIC capacity panel under the Gantt (step 2) |
| **Work calendars** | Each crew its own working week; holidays stop everyone | ★★ | Workdays/week from Setup + Indonesian holidays (Q3) |
| **Effort-driven planning** | Work = days × hours/day; fixed work / duration / units | ★★ | The maths of our forecast: hours fixed, PIC hours/day sets the duration |
| Splitter panels | Task tree · timeline · pinned KPI grid, one scrollbar | ★★ | Right-hand KPI columns (index, quota) |
| Single resource per task | Bars coloured by owner, click a person to filter | ★★ | Colour by PIC |
| Rollup vs preview | A collapsed project row shows its children's bars on one line | ★★ | One line per project when collapsed, 8 types visible |
| Task label position | Labels above / below / inside bars | ★ | Small polish |
| Unscheduled tasks | Backlog vs scheduled, dashed placeholder for undated bars | ★ | Types with no MPP date ("UID tidak ditemukan") shown as dashed |
| Split tasks | One task in segments with labelled pauses | ★ | Logged work with gaps (days without log) |
| PERT chart | Dependency network as a diagram | ★ | Only with links |
| Export and import hub | PDF/PNG/Excel/MS Project/P6, import MPP or P6 files | ★ | Uses DHTMLX's export server; our upload already reads MPP via the workbook |
| Minute scale | One day in minutes, two shifts | ✗ | Not our scale |
| Context menu, grid row buttons, multiselect + indent, custom task editor, highlight drag position, inline editors, on-demand branch loading | Editing helpers | ✗ | Weave does not edit the plan |
| AI Gantt maker · AI theme builder · AI semantic search | Chat that builds or styles a Gantt; search by meaning | ✗ | Not needed now |
| Switch locale | Language switch, right-to-left | ✗ | Explorer is Indonesian |
| React / Angular / Vue demos (≈ 30), Salesforce, Node, Laravel, .NET backends | The same features per framework or server | ✗ | Our own React code |

---

## 5. Display rules worth copying (seen across the demos)

- Plan = thin bar under the real bar (baseline), not a second row.
- Late = colour **and** a number ("+7d"), never colour alone.
- One vertical line for today/report date; the progress line bends from it.
- Legend in the footer, plus one summary line ("Current delay · opening 27 Jun (+12d vs baseline)").
- Toggles for each overlay (critical path, slack, indicators, progress line) so the default view stays calm.
- Every date offset from **today** in demo data so screens never look stale; for us, from the upload's reference date.

---

## 6. Proposed order (updated with this research)

1. Zoom levels + today/report line + zoom to fit · plan bar under the actual bar · deadline flag and "+N hari" · tooltips. *(agreed 2 Dec)*
2. Progress line + S-curve (planned vs logged hours) on Ringkasan/Proyek.
3. Forecast engine (§2) → forecast finish, slip, recovery "what if". Critical path once links exist.
4. PIC capacity panel / swimlanes / calendar (Unit view), together with phase 5 Kapasitas.
5. Group by, health column, print/PDF.

---

## 7. Open questions

### Answered 2 Dec 2026

| # | Question | Answer |
|---|---|---|
| 1 | What should auto scheduling do in Weave? | **Full planning in Weave**: Weave becomes the master for dates (drag, links, constraints, saved) |
| 2 | Where do links between work types come from? | **From MS Project** (Predecessors column in the export) |
| 3 | Capacity basis | **Setup hours/day × workdays − Indonesian public holidays − each person's leave** from the attendance system |
| 4 | Views after step 1 | **All four**: progress line, S-curve, health signals, PIC calendar |

### What these answers change

- **Answer 1 reverses a decision in PROJECT_HOURS_DASHBOARD.md §1** ("the Excel workbook stays the master; the Explorer never edits"). Planning moves from read-only to editable. Plan data needs its own tables that are not replaced by each upload (today every upload replaces the snapshot). It also needs edit rights per badge, a history of who changed what, and a rule for what happens when a new upload brings different MPP dates.
- **Answers 1 + 2 together**: MS Project becomes the *import* (first plan + links), and Weave the place where the plan lives afterwards. §2's "not wanted" list (drag to save, add tasks, undo/redo) becomes wanted.
- **Answer 3**: the attendance system already sends leave per person per date (`weave_attendance_day` → `leaves`, from `leave_days`). But workbook PICs are **names** (Setup C47:C58), not emails or badges. Each PIC has to be linked to a Weave user once, as projects already are. Where the public holidays come from is still open.
- **Answer 4**: "health signals" needs a new input (who sets blocker / waiting on client, and where).

### Answered 2 Dec 2026 (follow-up)

| # | Question | Answer |
|---|---|---|
| 5 | What happens to MS Project? | **Re-import, Weave wins**: each upload brings MPP again and Weave shows what differs from its own plan. Plus a **"Sync from MPP"** button to take MPP's dates and links again when wanted |
| 6 | Who may edit the plan? | A new **`planner`** right per badge, next to upload/view. Uploaders get it now; more badges later |
| 7 | Log Harian | Log Harian **already comes from Weave's `work_logs`** (exported to the workbook). So the hours can be read from Weave directly, without the workbook round trip |
| 8 | Public holidays | **Attendance system**. It has `public.holidays (day)`, already used by `dashBoc/tv_presence.sql` to skip holidays |

### Resulting shape (now specified in PROJECT_HOURS_DASHBOARD.md §13, phase 6)

```
MS Project export ──(upload / "Sync from MPP")──► ph_mpp_* snapshot ──► diff vs plan ──► planner accepts per task
                                                                                │
Weave plan tables (kept across uploads)  ◄──────────── edits by `planner` badges ┘
  tasks (project × work type, + MPP sub-tasks?) · links (FS/SS/FF/SF + lag) · constraints · baseline(s) · change history
        │
        ├── scheduling engine (CPM forward/backward pass on working days) → dates, slack, critical path, conflicts
        │       working days = Setup hours/day × workdays − holidays (attendance `holidays`) − leave (attendance `leave_days`)
        ├── hours: Weave `work_logs` (live), allocations: workbook upload (until decided otherwise)
        └── views: Gantt (step 1) · progress line · S-curve · health signals · PIC calendar · capacity panel
```

### Answered 2 Dec 2026 (second follow-up)

| # | Question | Answer |
|---|---|---|
| 9 | Allocated hours | **In Weave, seeded by the upload**: imported from Setup, then edited by planners (same "Weave wins + sync" rule as MPP) |
| 10 | Plan rows | **8 work types + MPP sub-tasks** later; **for now only the 8 work types** per project. Links sit between work types |
| 11 | People | **Plan on Weave users**: their badge links them to attendance leave and to their own `work_logs`. Workbook PIC names are matched to users once, on import |
| 14 | Baselines | **Every accepted MPP sync** becomes the new baseline automatically (older ones kept for history) |

With answer 10, MPP links between sub-tasks have to be **lifted to the work-type level** on import: a link from a task mapped to type A to a task mapped to type B becomes A → B. Lag is taken from the link, and a loop or a self-link is dropped and reported. Done in the upload check, so the planner sees the result before accepting.

### Answered 2 Dec 2026 (third follow-up)

| # | Question | Answer |
|---|---|---|
| 12 | Health signals | Set by **planners only**. A work type can carry **several** signals at once (e.g. blocker + waiting on client) |
| 13 | Where links land | In the workbook's **MPP Mapping** sheet |

**What answer 13 means**: MPP Mapping has one row per project × work type (rows 5–164; D rule, E:G UID 1–3, H:I manual dates, J:O calculated). A links column there states links **between work types directly**, which fits answer 10 (8 types first). Proposal, to confirm:

- New input column **P "Predecessors"** on each row, in MS Project's own syntax but with **work type numbers 1–8 of the same project** instead of task IDs: `1FS`, `2FS+3d`, `3SS;4FF-1d`. Empty = no predecessor.
- The upload reads it into `ph_mpp_map.predecessors`. The check table reports unknown type numbers, links to itself and loops before the planner accepts.
- Lifting links from MS Project sub-tasks (§7, answer 10) is then not needed for now. It comes back when sub-tasks become plan rows.

**Confirmed 2 Dec 2026**: column P with this format. Prepared as **workbook v24** (`dashBoc/Project_Hour_Tracker_Dashboard_Automation_v24.xlsx`):
- MPP Mapping P4 "Predecessors", P5:P164 yellow input cells with an input message explaining the format, column width 18, legend at Q36:R40, a sentence added to the A2 instructions. Petunjuk C14 mentions the new column.
- Only those two sheets' XML was edited (Excel is not installed here, and openpyxl would drop charts and extensions). Every other part of the file is byte-identical to v23.
- Weave's current upload reads v24 **exactly like v23** (same payload, no errors). Column P is read once the planning schema (v12) is built.

### PRO trial in Weave (3 Dec 2026)

- Trial packages downloaded to `F:\_data\DHTMLX` (Gantt 10.1.1 PRO evaluation + React wrapper, plus the other DHTMLX trials). Licence: evaluation only, 30 days; the library itself shows "evaluation expired" 60 days after its build (about 31 Jan 2027).
- Weave installs `@dhx/trial-react-gantt@10.1.1` from DHTMLX's public trial registry (`.npmrc`: `@dhx:registry=https://npm.dhtmlx.com`); the file is byte-identical to the download. **Before go-live**: buy the licence and swap to `@dhx/react-gantt` (private registry, login), or remove the page.
- New page **`/proyek/rencana`** (tab "Rencana", view right): all active projects in one Gantt. Data: `ph_explorer()` + `ph_plan_get()` per linked project; a project with a Weave plan shows plan dates, links and baseline; one without shows the MS Project dates (dashed outline, read-only). Files: `lib/projectHours/rencana.ts` (+ tests), `components/proyek/RencanaGantt.tsx`, `app/proyek/rencana/page.tsx`, CSS `.ph-rg*` in `proyek.css`.
- Toolbar: zoom Minggu/Bulan/Kuartal, Hari ini, group by Proyek/PIC/Health, project picker, Jalur kritis (only with one project: DHTMLX measures the critical path against the end of everything on the chart, so `project_end` is set to the shown project's finish), Baseline. Planners: drag bars, draw links, auto-scheduling moves linked work types, undo/redo, "Kembalikan". **Nothing is saved** (saving = step 6c).
- Library quirks found and handled: (1) rows handed back by `batchSave` carry serialized dates (`constraint_date`, baselines) that the chart cannot draw when fed back → converted to `Date`; (2) the `baselines` prop was dropped when the rows were reloaded → baselines are carried on each row (`task.baselines`); (3) `useUndoRedo` flags did not update → read `getUndoStack()` per render; (4) `baselines: true` draws nothing → full config object; (5) class name `.ph-gantt-bar` clashed with the Explorer's own Gantt → `.ph-rg-*`.

### Auto scheduling, saving and the samples run (3 Dec 2026)

Spec and checks: PROJECT_HOURS_DASHBOARD.md §13.14. The things that matter for later work:
- **Engine**: Gantt 10.1's own engine (`auto_scheduling.engine` "v2") is enough for Weave:
  - `solve`, `preview` with critical path and slack, `analyze`;
  - constraints, conflict "keep", `use_progress`.
  - Our own `schedule.ts` (§13.6) is no longer needed.
  - `level`, `evaluate`, `slots` and `suggestAssignments` throw without a scheduling engine that has resources. That engine is the separate **DHTMLX Planning Engine**:
    - npm `@dhx/plen-js`, trial `@dhx/plen-js-trial`, from DHTMLX's private git registry;
    - its own licence; the trial is limited to 50–100 tasks;
    - registering it moves the `@dhx` scope (keep `npm.dhtmlx.com` for the Gantt).
  - The `19_planning_engine` samples load a demo WASM build from dhtmlx.com. Fine to try; not for Weave.
- **Behaviour learned**:
  - With `apply_constraints: true`, an ASAP task without predecessors moves to the project start when anything is scheduled. Weave holds such rows on their start with an SNET "anchor" that is never saved.
  - A drag sets SNET on the moved bar, as MS Project does.
  - `autoSchedule(id)` schedules the whole connected group. A plan whose saved dates break a link (negative slack) is corrected on the first edit; the preview strip shows it before Simpan.
  - With `duration_unit: 'day'`, work time must be the whole day (`0:00-24:00`). With 8:00–17:00 a moved bar lands on odd hours and dates.
  - `batchSave` hands dates back as zoned ISO strings (`…T17:00:00.000Z` = next day in Jakarta). They must be read as moments, not by their text.
- **Samples run**: all 246 sample pages of `gantt_trial/samples` loaded headless (`dashBoc/.playwright-mcp/run-samples.js`). 236 draw with no error. The other 10 need a backend or a file import: REST save, branch loading, MS Project / Primavera / Excel import, local-storage data processor, the empty-state demos, keyboard inline edit, constructor/destructor.
  - Screenshots of the ones relevant to Weave: `dashBoc/.playwright-mcp/samples-shots/`.
  - Taken into Weave: auto scheduling with preview, constraints, critical path with slack, baselines, holidays calendar, grouping, undo.
  - Good next candidates:
    - `50_showcase/30_progress_line` (progress line at the status date);
    - `27_s_curve`;
    - `11_resources/09_resource_histogram` (PIC load, from the plan hours);
    - `50_showcase/07_deadline_lock` (deadline at the baseline finish);
    - `08_api/25_what_if_preview` (scenario buttons).

---

## 8. Rencana: the 19 features asked for on 8 Dec 2026, checked against Gantt 10.1.1 PRO

Checked against the trial's own samples (`F:\_data\DHTMLX\_x\gantt_trial\samples\50_showcase`, the same library Weave runs),
three online demos (PERT, enterprise, splitter panels), the React wrapper's props (`tasks, links, calendars, resources,
resourceAssignments, baselines, markers, plugins, templates, config` incl. `layout`, `filter, resourceFilter, groupTasks,
customLightbox, inlineEditors`) and Weave's data. Rencana today: zoom Minggu/Bulan/Kuartal, today line, group by
Proyek/Tim/Tipe/Health, critical path + slack column (one project), baselines, auto scheduling with preview, save, undo,
the DHTMLX dialog with PIC and constraint.

Everything below is in Gantt PRO (the evaluation build has it); none needs the separate Planning Engine. Only PERT done
the DHTMLX way needs another product (DHTMLX Diagram, own licence).

| # | Asked | Sample | Verdict | Size | Needs |
|---|---|---|---|---|---|
| 1 | Search bar for tasks | (filter) | Yes | ½ d | `filter` prop on project, type, PIC |
| 2 | Filter on PIC, bars coloured by PIC (single resource per task) | 19_single_resource | Yes | ½ d | PIC chips; lane colours exist |
| 3 | Several views + zoom to fit | 21_zoom_to_fit | Yes | ½ d | add Hari and Tahun; "Pas" fits the shown project(s) |
| 4 | Highlight drag position | 24_highlight_drag | Yes | ½ d | task layer while dragging |
| 5 | Task label position, optional | 26_task_label_position_controls | Yes | ½ d | toggle inside / right / left / off |
| 6 | Progress line, show / hide | 30_progress_line | Yes | ½–1 d | expected % at today from the plan window vs approved progress |
| 7 | Deadline + lock | 07_deadline_lock | Yes | 1 d | deadline = baseline (R0) finish; overrun shaded; lock = FNLT constraint (exists) |
| 8 | Show slack (critical path & slack) | 04_critical_path_slack | Yes | ½ d | slack column exists; add the dashed float bar + toggle. Means little without links |
| 9 | Splitter panels for allocated vs logged hours | 18_grid_sections | Yes | 1 d | pinned right grid Alokasi · Tercatat · Sisa · % with a splitter |
| 10 | Person load under the chart (enterprise demo) | 01_advanced, 09_resource_histogram | Yes | 2–3 d | people = Automation (ph_team); assignments = planned PICs (v15); hours = allocation spread over working days; capacity 8 h/day − holidays; red over capacity |
| 11 | Drag & drop to assign (team planner) | 09_team_planner | Yes | 1–2 d | drag a bar between Tim lanes, or a person from the load panel onto a task; saved with ph_plan_apply (people) |
| 12 | Bottleneck focus (work & material resources) | 10_work_material_resources | Yes, work side | +1 d on #10 | days over capacity marked, jump to the next one, the tasks behind it. No material/equipment data in Weave |
| 13 | Health indicators on the Health group | 05_indicators | Yes | 1–2 d | icons per row: health, signals, deadline met / tight / slipping; "only what needs action". The signals table exists (v12) but nothing sets it yet: add to #16 |
| 14 | S-curve per project (one project selected) | 27_s_curve | Yes | 1–2 d | planned hours (allocation over the plan), logged hours (Weave), earned (progress × allocation) |
| 15 | Work calendars, days off | 13_work_calendar_scheduling_clear | Yes, in two steps | 1 d + 1–2 d | the company calendar is EMPTY today: `ph_calendar_holidays` was never filled (step 6e). Step 1: read #36's `public.holidays` (migration). Step 2: personal leave needs future leave from the attendance system |
| 16 | Custom task editor | 31_custom_task_editor | Yes | 2 d | our own React dialog through `customLightbox`: dates, PIC chips with their load, hours, constraint, deadline lock, signals |
| 17 | Effort-driven planning | 37_effort_driven_planning | Yes, after a decision | 2–3 d | `config.effort` (PRO): hours fixed, more PICs → shorter. Decide what stays fixed when a PIC is added; after #10 |
| 18 | Split tasks (propose a split) | 33_split_tasks | Yes, the biggest | 3–5 d | the plan keeps one start/finish per type: needs plan segments (table + migration), saving, scheduling with pauses, project page and TV |
| 19 | PERT chart | online demo (DHTMLX Diagram) | Later | ½–1 d own SVG, or Diagram licence | needs links first: only projects with MPP column P or an XML import have them |

Count: **16 of 19 can be built on what Weave has** (9 small, 7 medium), **2 need a decision or new data** (effort-driven,
split tasks), **1 needs links first** (PERT). The material part of #12 does not apply (no equipment data).

Proposed order (all toggles off by default, so the chart stays calm):
1. ≈ 3 days: #1–#9.
2. ≈ 6–8 days: #10 + #12, #15 step 1, #11, #16 (+ signals → #13), #14.
3. After decisions: #15 step 2 (leave from attendance), #17, #18, #19.

Gate: all of it runs on the DHTMLX evaluation build (30 days from 3 Dec; the library itself says "evaluation expired"
about 31 Jan 2027). Buying Gantt PRO (step A2) comes before phase 2.
