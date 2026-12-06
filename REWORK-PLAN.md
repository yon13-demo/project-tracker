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
- [ ] A1b Move the `getSession()` fallback (login stays when `getUser()` fails for a moment) out of this branch: it changes the main Weave login, not Project Hours. It goes to its own branch `fix/session-fallback` off main, for a separate merge. Brief: `briefs/A1b.md`.
- [x] A2 DHTMLX Gantt: **decided 7 Dec — we go with DHTMLX.** Buy the PRO licence (owner: you) and put the licence key in the live config before G2. Until it is bought, Rencana stays preview-only (trial). Nothing else waits on it. No code change needed for the decision itself.
- [ ] A3 Merge the docs: `PROJECT_HOURS_DASHBOARD.md` = spec, this file = plan, delete `NEXT-STEPS.md`.

### Phase B — One set of people
- [ ] B1 Table `ph_person_alias (alias, profile_id)`: "Alvin"→Alfin, "Ijen"→Ijlaluddin, MPP resource names → profiles. A small screen in Weave Akses to edit it.
- [ ] B2 Every name the system reads (upload PIC list, Log Harian, MPP resources) goes through the alias. Upload check warns on unknown names.
- [ ] B3 Irsyad and Tito **are Automation** (decided 7 Dec): set their Weave division to Automation (migration or Akses screen) so they appear as PICs and in the Tim load.

### Phase C — MS Project straight into Weave
- [x] C1 Read the R0 plan (XML, 4 Dec). It is a **master schedule of 5 projects**; automation types 1–6 sit under "Electrical and Automation Engineering Design"; resources = PIC but only 4 people on 11 tasks; baseline only on Egypt. Rules for the PM / MS Project agent: **`MSPROJECT-CONVENTIONS.md`**.
- [ ] C1b PM (or the MS Project agent) applies `MSPROJECT-CONVENTIONS.md` and saves R0 again as XML. **The PM accepted all 11 rules on 7 Dec**, including adding FAT and Test and Commissioning and splitting Montreal into the standard types. This is the longest wait, so it starts first.
- [ ] C2 **Import wizard** in Weave (`/proyek/rencana` → "Impor MS Project"): upload XML → preview tree → map MPP tasks to the 8 work types (auto by WBS/name, remembered per project) → map resources to people (B1) → result.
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
- [ ] F1 Storyboard (one chat, no code): scenes, what each says in one sentence, how long, what moves. Reviewed with you before building.
- [ ] F2 Prototype one scene ("project in focus") with real data; agree the visual language (type scale, colour, motion).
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

## 6. Backlog (not in a phase yet)

Carried over from the old `NEXT-STEPS.md`. Pick one only when a phase does not need the chat.
- Assign PICs in Rencana (Tim view), then check that TV slides 6 and 3 fill (the 4-week estimate is empty until then).
- Rencana: drag a bar between Tim lanes to reassign the PIC.
- Rencana: capacity warning when assigning a PIC already over 40 h/week (same estimate as TV slide 3).
