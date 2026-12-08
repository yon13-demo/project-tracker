# Project Hours — rework plan (4 Dec 2026, updated 7 Dec 2026)

One flow, from the PM's plan in MS Project to the weekly report on the TV, with one owner for each piece of data.
This file is the **plan**; the spec (what is built and how it behaves) is **`PROJECT_HOURS_DASHBOARD.md`**. It replaces the old `NEXT-STEPS.md` (deleted in A3): every new chat starts here, does **one step**, and ticks it.
Who plans, builds and reviews each step: **`AGENT-WORKFLOW.md`**. Step briefs live in `briefs/`, review notes in `reviews/`.

```
 ① PLAN            ② TRACK (small)        ② TRACK (scale)          ③ REPORT               ④ PRESENT
 MS Project .mpp → Excel v24 workbook  →  Weave /proyek          → weekly snapshot     → TV story, animated
 PM, kickoff R0    one PC, few projects    many projects, team     frozen every Friday    focus by focus
 (baseline)        offline, familiar       hours + plan + PIC      reproducible numbers   (slides 1–6 today)
```

## 1. Where we are (honest)

| Layer | Today | Problem |
|---|---|---|
| ① MS Project | PM builds the plan (tasks, dates, PIC, links). Example: `[PLAN] Proj Sch LOreal Canada Montreal 20T SMS Skid_R0.mpp` | Reaches Weave only through Excel: tasks copied into sheet **MPP Data**, then mapped by UID by hand in **MPP Mapping**. The PICs (MPP resources) and the baseline are lost on the way |
| ② Excel v24 | Setup, Log Harian, MPP Data/Mapping, Project 1–6, Ringkasan. Spec: `Project_Hour_Tracker_v24_AsBuilt_Spec.md` | Fixed size (6 projects × 8 types, 2,000 log rows). Same rules are coded twice (Excel formulas + SQL) |
| ② Weave | Upload of v24 → Explorer; Rencana Gantt (DHTMLX trial) is master of the plan after seeding; hours and PIC from Weave (v13–v17) | Names differ between the upload and Weave (Alvin/Alfin, Ijen/Ijlaluddin). On branch `feat/project-hours`, committed 7 Dec (A1), not merged. DHTMLX PRO to be bought before G2 (A2) |
| ③ Weekly report | None as such: the TV shows "now" | Monday's numbers change on Tuesday; no "this week vs last week" |
| ④ TV | 6 static slides grown one by one | Not a story; every slide looks the same; no focus |

## 2. Who owns what (target)

| Data | Owner | Everyone else |
|---|---|---|
| Projects, codes, client | Weave `projects` | Excel / MPP refer to them by code |
| Plan R0 (dates, links, hours, PIC) | **MS Project**, once at kickoff → becomes **baseline R0** in Weave | — |
| Plan after kickoff | **Weave Rencana** | A new MPP revision (R1, R2…) arrives as a *proposal*: "Sync dari MPP" per row (spec §13.5) |
| Actual hours | Weave `work_logs` | Excel Log Harian only for projects not in Weave |
| Progress | Weave approved progress | — |
| People and names | Weave `profiles` (division Automation) | MPP resource names and Excel PIC names map to them through one alias table |
| Rules (alarms, index, bentrok) | SQL (tested against Excel v23/v24 cell for cell) | Excel keeps its formulas for offline use |
| Weekly figures | **Weekly snapshot** (new) | TV and any export read the snapshot, not live data |

Excel's place: **a small-data tool and an export, no longer the main road into Weave.** It stays fully usable for a few projects on one PC, and Weave can export the same v24 layout.

## 3. Phases

Each step is one chat. "Done" = tests pass + checked in the real app/TV + doc updated.
Boxes: `[ ]` to do · `[~]` built and reviewed, waiting for the owner's check (set by `scripts/run-step.ps1`) · `[x]` checked and done (only the owner sets this).

### Phase A — Stabilise (before anything new)
- [x] A1 Commit `feat/project-hours` in logical commits (SQL v11–v17, Explorer, Rencana, TV); no secrets, no workbook.
- [x] A1b Move the `getSession()` fallback (login stays when `getUser()` fails for a moment) out of this branch: it changes the main Weave login, not Project Hours. It goes to its own branch `fix/session-fallback` off main, for a separate merge. Brief: `briefs/A1b.md`.
- [x] A2 DHTMLX Gantt: **decided 7 Dec — we go with DHTMLX.** Buy the PRO licence (owner: you) and put the licence key in the live config before G2. Until it is bought, Rencana stays preview-only (trial). Nothing else waits on it. No code change needed for the decision itself.
- [x] A3 Merge the docs: `PROJECT_HOURS_DASHBOARD.md` = spec, this file = plan, delete `NEXT-STEPS.md`.

### Phase B — One set of people
- [x] B0 Checked 7 Dec: "Mochamad" = Mochamad Reyhan Fikri and "Muhammad R." = Muhammad Izzatito Rahman (Tito) are **two people**; nothing to merge. Both go by their second name, so B1 should also give each person the name colleagues use on the TV (Reyhan, Tito, Ijen).
- [ ] B1 Table `ph_person_alias (alias, profile_id)`: "Alvin"→Alfin, "Ijen"→Ijlaluddin, MPP resource names → profiles. A small screen in Weave Akses to edit it.
- [ ] B2 Every name the system reads (upload PIC list, Log Harian, MPP resources) goes through the alias. Upload check warns on unknown names.
- [ ] B3 Irsyad and Tito **are Automation** (decided 7 Dec): set their Weave division to Automation (migration or Akses screen) so they appear as PICs and in the Tim load.

### Phase C — MS Project straight into Weave
- [x] C1 Read the R0 plan (XML, 4 Dec). It is a **master schedule of 5 projects**; automation types 1–6 sit under "Electrical and Automation Engineering Design"; resources = PIC but only 4 people on 11 tasks; baseline only on Egypt. Rules for the PM / MS Project agent: **`MSPROJECT-CONVENTIONS.md`**.
- [ ] C1b PM (or the MS Project agent) applies `MSPROJECT-CONVENTIONS.md` and saves R0 again as XML. **The PM accepted all 11 rules on 7 Dec**, including adding FAT and Test and Commissioning and splitting Montreal into the standard types. This is the longest wait, so it starts first.
- [ ] C2 (built 8 Dec as part of H4, on the project page: see H4) **Import wizard** in Weave (`/proyek/rencana` → "Impor MS Project"): upload XML → preview tree → map MPP tasks to the 8 work types (auto by WBS/name, remembered per project) → map resources to people (B1) → result.
- [ ] C3 First import of a project = plan **seeded + baseline R0**. Later imports (R1, R2…) = **proposal** with "Sync dari MPP" (spec §13.5, step 6d), each sync a new baseline.
- [ ] C4 Keep MPP sub-tasks under each work type (read-only rows in the Gantt), so the PM's detail is not lost.
- [ ] C5 Test with L'Oréal R0 end to end: import → Rencana → TV slides 4 and 6.

### Phase D — Excel as tool and export
- [ ] D1 "Unduh Excel v24" from Weave: the same workbook layout filled from Weave (plan, hours, PIC), for people who want Excel.
- [ ] D2 Upload stays for projects tracked only in Excel; the parity test (Excel cached values = SQL) stays in CI.
- [ ] D3 Write in the spec when to use which: ≤ 6 projects and no Weave logging → Excel; otherwise Weave.

### Phase E — The weekly report (the data under the presentation)
- [x] E1 Content agreed 7 Dec. Management asks every Monday for three things: **task status, the PIC of each task, and overload.** The report below is built around those three.
- [ ] E2 `ph_weekly_snapshots`: frozen every Friday 17:00 (pg_cron) — per project, per type, per person. The TV shows "minggu 49" and compares with "minggu 48".
- [ ] E3 What changed since last week: finish dates moved (from baselines/changes), hours burned vs plan, progress gained, new alarms, people over capacity.
- [ ] E4 Export the same week as PDF for email.

Weekly report content (agreed 7 Dec):
1. **Task status**: every work type of every active project, with status (not started / in progress / done / late), approved progress, and slip vs baseline R0.
2. **PIC per task**: who owns each work type (from the alias-resolved resources).
3. **Overload**: per person, last 4 weeks and next 4 weeks, overloaded weeks marked, with the tasks that cause it.
4. Headline above all three: active projects, on track / at risk / late, people overloaded.
Extras, only if management asks later: what changed this week (plan moves, new alarms), next week's milestones.

### Phase F — Presentation v2: infographic, animated, focus by focus
Goal: the TV tells the week as a story instead of cycling 6 static tables.
Since 7 Dec this is part of the office-wide TV plan (option C): **`dashBoc/TV-PLAN.md`**. F3–F5 there are steps 2 and 4.
- [ ] F1 Storyboard (one chat, no code): scenes, what each says in one sentence, how long, what moves. Reviewed with you before building.
- [x] F2 Prototype with real data (7 Dec): `dashBoc/project/story.html`, 7 scenes ~104 s, techniques from the reference clips in `dashBoc/resources` (bars rising, tiles dropping, rings sweeping, callouts, sliding timeline). Next: your review, then more stories (ISO, HSE).
- [ ] F3 Build the scene engine: one HTML page, scenes with enter → hold → exit, data-driven order (projects at risk first), same 1920×1080 and 5-minute refresh, `prefers-reduced-motion` fallback.
- [ ] F4 Scenes:

| # | Scene | What moves |
|---|---|---|
| 1 | **Minggu ini** — 4 big numbers | numbers count up, status dots fill |
| 2 | **Portofolio** — all projects as tiles | tiles arrange by health; at-risk tiles pulse once |
| 3 | **Fokus proyek** (one per at-risk project) | zoom from portfolio into the project: baseline R0 bar, then today's plan slides to its new finish (the slip), hours burn bar fills |
| 4 | **Tim** — load per person | heat cells fill week by week; overloaded weeks flash red once |
| 5 | **Yang berubah** | each change slides in as a card: old date → new date |
| 6 | **Minggu depan** | milestones drop onto a week strip |

Rule for the storyboard (F1): the three things management asks for must be readable on the TV. Scene 3 lists the 8 work types with status and PIC; scene 4 shows overload and names the tasks behind it. Scene 5 and 6 are extras and can come last.

- [ ] F5 Replace slides 1–6 in the slideshow once v2 is accepted; keep v1 at `?v=1` for a month.

### Phase G — Go live
- [ ] G1 Migrations in order on the live Supabase (already v11–v17), then the new ones.
- [ ] G2 Merge to main; Explorer + Rencana on weave.web.id (only with the licence from A2).
- [ ] G3 Short guide for the PM (MPP → XML → import) and for planners (Rencana, PIC).

### Phase H — Project management in Weave (decided 8 Dec 2026, running now)
Admins need one place per project to see every task and its timeline, and a way to bring a new MPP revision in. The
admin's **Daftar Proyek** is a flat list that says little. Owner's decisions (8 Dec): a page per project if it loads
faster and is more structured; **one task system**; the list gets columns; a new phase, executed now.

Where things stand (read from the repo, 8 Dec):
- Project Hours knows only the projects of the **uploaded workbook** (`ph_projects`, slots, linked to Weave projects by
  name in `ph_project_links`); Weave itself has 28 projects. The Explorer, Rencana and the TV therefore show 6.
- Underneath, the tasks are **already shared**: v10 gives every Weave project the 8 Automation `project_tasks`, v12 hangs
  the plan on them (their dates and budget hours mirror it), v13 takes hours and approved progress from Weave's own
  entries on them. Not shared: the list of projects (workbook), the **progress formula** (Daftar Proyek: a plain average
  per discipline; Project Hours: weighted by allocated hours, so Henkel is 10 % in the list and 12 % on the TV) and the
  screens (task panel in admin, `/proyek` for Project Hours).
- The MPP reaches Weave only through the v24 workbook (sheet MPP Data). Once a project's plan is seeded, later uploads
  are only stored as a "proposal"; **Sync dari MPP** (spec §13.5, step 6d) is not built. C2 (XML import) is not built
  and waits for C1b.
- `/proyek` (Explorer, Rencana, Upload, Akses) exists on `feat/project-hours` only; Rencana needs the DHTMLX licence (A2)
  before G2. Live Supabase already has v11–v17.

- [ ] H1 **Daftar Proyek as a table that says something**: columns Nomor · Klien · Pekerjaan · Progress · Plan finish ·
  Status; the four row buttons fit (delete was clipped: the column was sized for three before the task button came);
  no "0%" on a project where nothing was reported; the name without the project number it repeats. UI only.
  Built 8 Dec (not committed; `briefs/H1.md`): waiting for the `agy` review and your check in the app.
- [ ] H2 **A page per project, `/proyek/[kode]`**, for every Weave project (not only the workbook's): header (client,
  status, plan start–finish, allocated vs used hours, progress and where it comes from), the task list (the 8 Automation
  work types and the project's other tasks: status, approved progress, PIC, plan dates, hours), a read-only timeline
  (plan vs baseline vs today; no DHTMLX, so it can go live without the licence), hours per person. One new function
  `ph_project(p_code)` that reads Weave's own tables for that one project. Opened from Daftar Proyek and from `/proyek`.
  Brief: `briefs/H2.md` (migration v19; v18 is skipped, the withdrawn "v18 merge" must never run).
  Built 8 Dec (not committed): `supabase/schema-v19-project-page.sql` + `tests/ph-v19.sql` (258 SQL tests pass), `app/proyek/[kode]`,
  `components/proyek/ProjectPage.tsx`, `lib/projectHours/project.ts`. Linked from Daftar Proyek (the name) and the Explorer drawer.
  Live: you run v19 in the SQL Editor, then check IFF and one project outside the workbook.
- [ ] H3 **One task system**: Project Hours takes its projects from Weave (every active project with a plan or Automation
  hours), not from the workbook's slots; **one progress formula** (each task's approved progress × its allocated hours)
  in Daftar Proyek, the project page, the Explorer and the TV. The workbook upload stays as a way to bring an MPP plan in.
- [ ] H4 **"Perbarui referensi MPP"** on the project page (planners): bring a new MPP revision (the v24 workbook today,
  the XML of C2 later), see per work type what would change, take it row by row ("Sync dari MPP", §13.5 step 6d), each
  sync a new baseline. This is C3's sync part, moved here.
  Built 8 Dec (not committed), together with C2: `lib/projectHours/msproject.ts` reads the XML in the browser (own small
  XML reader; types by Text1 "Weave Tipe", else by name, split tasks folded into one type; Work or assignment hours;
  resources → Automation people; links between types; Baseline 0). `supabase/schema-v20-mpp-import.sql` (+ `tests/ph-v20.sql`):
  `ph_mpp_import` (first file = the plan + baseline R0, later files = a proposal), `ph_mpp_latest`, `ph_mpp_sync` (rows
  taken over, reason mpp_sync, new baseline). Card "Referensi MS Project" on `/proyek/[kode]`. A .mpp is refused with
  "Save As XML". Tested on the real L'Oréal R3 export (ms-projects/, never committed).

### Phase I — Rencana with the DHTMLX demo features (owner's list, 8 Dec 2026)
The owner picked 19 features from DHTMLX's demos for `/proyek/rencana`; the count and the order are in
`GANTT_RESEARCH.md` §8 (on `feat/explorer-periods`): 9 small, 7 medium, 2 need a decision, PERT needs links first.
- [x] I1 **Batch 1, the 9 small ones** (built 8 Dec, branch `feat/rencana-batch1`). A second toolbar row "Filter dan
  lapisan" on Rencana, everything off by default:
  search (type, project or PIC; a matching project shows all its types) · PIC filter (incl. "Belum ditugaskan") ·
  colour by PIC (first planned person) · zoom Hari and Tahun beside Minggu/Bulan/Kuartal, plus **Pas** (finest zoom at
  which the shown work fits) · drag position (the dragged bar's row and days highlighted, with its dates) · bar label
  inside / right / left / off · **Garis progress** (red line at today that bends left to where a late type's progress has
  reached; types with 0 h planned are skipped) · **Tenggat** = the baseline's finish (DHTMLX's deadline flag, the part of
  a bar after it hatched red, "lewat N hari kerja" in the tooltip) · **Kunci tenggat** (a planned bar cannot be dragged
  past its deadline; it stops there with a message) · **Slack** (one project: a dashed bar after each type, "+N hr") ·
  **Panel jam** (a pinned grid right of the timeline: Alokasi, Tercatat, Sisa, %, with splitters).
  Helpers with tests: `lib/projectHours/rencanaView.ts`. Library notes: a layout change re-initialises the same chart
  (no remount, or `useZoom` loses its levels) and clears custom task layers, so they are added again on
  `onGanttLayoutReady`; `batchSave` clears messages, so the lock's message is kept for 2 s.
- [x] I2 **Batch 2, the medium ones** (built 8 Dec on the trial, owner: "just start batch 2"; branch `feat/rencana-batch2`).
  **Beban orang**: a histogram under the chart (DHTMLX resource panel: planned hours per person per working day against
  hours/day, red where over), team cards with each person's peak, a bottleneck finder (runs of overloaded days, the work
  behind them, "Lihat" scrolls there and rings the bars). **Drag a person's card onto a planned type** to make them a PIC.
  **Our own task editor** (double click): dates with working days, allocated hours (saved as `allocated_hours`), PIC
  chips with their load in the window, constraint or deadline lock (FNLT at the baseline finish), signals (saved at once).
  **Health** (#13): a Status column on the Health grouping — aman / mepet / lewat from the pace of progress (forecast =
  start + working days so far ÷ progress) or a plan past its baseline; "beban" for an overloaded PIC; signal badges;
  "Perlu aksi" keeps only those rows. **Kurva S** for one project: planned (from the chart, unsaved moves too), earned
  (allocated × approved progress) and logged hours per week; colours checked with the dataviz validator; a table view.
  Migration **v21**: Weave's `public.holidays` count as days off for plan durations and the chart (cuti bersama per the
  admin setting); `ph_plan_signal_set` / `_clear`; `ph_curve`. Grouping is locked while changes are unsaved (a regroup
  rebuilt the rows and dropped them — an older bug). Helpers with tests: `rencanaLoad.ts`.
- [x] I3 **Batch 3, after the owner's decisions (8 Dec)** (same branch).
  **Effort-driven** ("it should shrink"): "Durasi ikut PIC", on by default — the hours stay, each person keeps the plan's
  pace: more PICs shorten a type, fewer lengthen it, more hours lengthen it; the start stays (editor and drag-to-assign).
  **Split tasks** ("every type"): a type paused and continued later. Scissors ("Gunting") cut a bar where it is clicked
  with a pause of N working days (the finish moves on by as much); the editor lists the parts, adds and removes pauses;
  a dragged split type keeps its pattern. Saved with the plan (v22 `ph_plan_segments`, field `segments`, undone like
  dates); load and the S-curve count only the parts' days. Dates without parts (an MS Project sync) make it one bar again.
  **Ketersediaan** ("another view, not combined with the master"): a view next to the Gantt — six weeks of the team,
  planned hours per day, days off (Log Harian leave, approved leave from attendance, `ph_leave`), holidays; a day off
  with work planned on it is outlined red. **Visibility levelled**: planners and admins see names, other viewers only
  how many are off per day, nobody the kind of leave (v22 `ph_availability`). **PERT** ("build it"): a view for one
  project — types as boxes by link depth, links as arrows, the critical path from our own pass (`rencanaPert.ts`); types
  without links listed; a double click opens the editor. Not done: the project page and the TV still draw a split type
  as one bar.

### Phase J — MS Project both ways, one selection (owner 8 Dec 2026)
"What I want to show my boss: he has his MPP … the changes in the dashboard (deadline, duration, PIC) reflected on his
MPP", and "the selection seems messy" across /proyek and Rencana.
- [x] J1 **/proyek/mpp, MS Project ↔ Weave** (built 8 Dec, branch `feat/proyek-mpp-sync`). One XML from MS Project: every
  project in it matched to its Weave project (number, remembered name, name; v23 `ph_mpp_maps` keeps the match and hand
  picks), the 8 types by name / Text1 with the template's names as marked guesses, MS Project next to Weave per type.
  *MS Project → Weave* uses v20 (`ph_mpp_import`, `ph_mpp_sync`). *Weave → MS Project* (`msprojectWrite.ts`) writes
  dates, durations, deadlines, PICs and hours into the PM's own file (only what differs; MS Project's element order;
  the file's own calendar), tags Text1 "Weave Tipe", adds the columns Weave Mulai / Selesai / PIC / Jam, and leaves tasks
  already started in MS Project alone (they would lose their progress). Checked by opening the written file in MS
  Project on this PC (COM) and saving it as .mpp. The Excel "MPP Mapping" step is no longer needed. Steps for the PM:
  MSPROJECT-CONVENTIONS.md, last section.
- [x] J2 **One selection bar** on every /proyek page: Periode (presets, own dates, "data per"), Proyek, Tipe, PIC, Health as
  compact menus with several values; Rencana: the same Proyek / PIC menus, then Zoom, Kelompok, **Lapisan** and **Alat**
  menus instead of three rows of chips. The selection carries over between the Explorer and Rencana (this browser).
  Nav: the views, then Rencana · MS Project; "Upload Excel" no longer the main button.
- [ ] J3 Not done: the project page and the TV show a split type as one bar; the converter from .mpp to XML stays MS
  Project's own Save As (a .mpp cannot be read in a browser; converting on a server would need Java + MPXJ).

## 4. Order and size

A (½ day) → B (1 day) → C (3–4 days) → E (2 days) → F (4–5 days) → D (2 days) → G (1 day).
D can move earlier if people still depend on Excel. F1–F2 (storyboard, prototype) can run beside C, since they need only today's data.

## 5. Decisions (4 Dec 2026, updated 7 Dec 2026)

| # | Question | Decision |
|---|---|---|
| 1 | Is Excel still a way **into** Weave, or only an export? | Both for now; new projects go MPP → Weave directly |
| 2 | Plan file format | MS Project **XML** (Save As); rules in `MSPROJECT-CONVENTIONS.md` |
| 3 | Who reads the weekly report, and on which day? | Management, Monday morning; snapshot Friday 17:00 |
| 4 | DHTMLX PRO licence: buy? | **Go with DHTMLX** (7 Dec). Buy PRO and add the key before G2; Rencana is preview-only until then; nothing else waits on it |
| 5 | Do MPP resources = the PIC of a work type? | **Yes** (confirmed in C1: Kinan, Ijen, Bagas, Irsyad on type tasks) |
| 6 | Irsyad and Tito: Automation or not? | **Automation** (7 Dec). Set in Weave, step B3 |
| 7 | Name pairs | Alvin = Alfin, Ijen = Ijlaluddin (7 Dec). More pairs are added in the alias screen (B1) |
| 8 | Does the PM accept the 11 MS Project rules? | **Yes** (7 Dec) |
| 9 | What does management ask every Monday? | Task status, PIC per task, overload (7 Dec) |
| 10 | Agents | Sonnet 5.5 plans, Opus 5.5 builds, `agy.exe` (Gemini 4 Hydrogen, High) reviews. See `AGENT-WORKFLOW.md` |
| 11 | A page per project? | **Yes** (8 Dec): `/proyek/[kode]`, if it loads faster and is more structured (phase H) |
| 12 | Admin project tasks (v7) and Project Hours work types: one or two systems? | **One** (8 Dec), step H3 |
| 13 | Daftar Proyek | Fixed on this branch; columns Nomor, Klien, Pekerjaan, Progress, Plan finish, Status; no project-type field; no "0%" when nothing was reported (8 Dec) |
| 14 | Effort-driven: what happens when a PIC is added? | **The type gets shorter** (8 Dec); the hours stay |
| 15 | Split tasks | **Every type can be split** (8 Dec) |
| 16 | Personal leave in Rencana | **A view of its own**, not on the main chart; visibility levelled: names for planners/admins, counts for viewers, never the leave type (8 Dec) |
| 17 | PERT | **Build it ourselves** (8 Dec), not DHTMLX Diagram |

## 6. Backlog (not in a phase yet)

Carried over from the old `NEXT-STEPS.md`. Pick one only when a phase does not need the chat.
- Assign PICs in Rencana (Tim view), then check that TV slides 6 and 3 fill (the 4-week estimate is empty until then).
- Rencana: drag a bar between Tim lanes to reassign the PIC.
- Rencana: capacity warning when assigning a PIC already over 40 h/week (same estimate as TV slide 3).
