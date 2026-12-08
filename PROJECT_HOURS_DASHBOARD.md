# Project Hours Dashboard — build spec (plan)

This file is the **spec**: what is built and how it must behave. What to do next, step by step: **`REWORK-PLAN.md`**.

Status: **phases 1–4 built** on Weave branch `feat/project-hours` (committed 7 Dec 2026, not merged yet; migrations v11–v17 already run on the live Weave Supabase), preview on the server PC; phase 5 not started (§12). **Phase 6, planning in Weave (§13): step 6a built 2 Dec 2026 (§13.13); 6b, 6c and 6f built 3 Dec 2026 with DHTMLX Gantt PRO's own engine (§13.14); 6d–6e not started.** Source: `Project_Hour_Tracker_Dashboard_Automation_v23.xlsx`; **v24** adds MPP Mapping column P "Predecessors" (§13.3).
A copy of this file is kept in both `dashBoc/` (TV) and `project-tracker/` (Weave).

Two separate products, fed by one upload:

1. **TV page**: `dashBoc/project/index.html` in the slideshow. Read-only, fixed views, rotates by itself.
2. **Project Hours Explorer**: a new section of Weave (`project-tracker`, route `/proyek`) for **management**. Filters, drill-down, export. Its look follows the *Talmo* template (§7).

### Decided (1 Dec 2026)

| Question | Decision |
|---|---|
| Names on the TV | Yes, PIC names may be shown |
| Who uploads | Badge **2** for now. More badges to come from the user |
| Who uses the Explorer | Management (badge list to come). Uploaders can see it too |
| Where the Explorer lives | Weave (`project-tracker`), so the data lives in **Weave's Supabase** (`xfbvrndsolancoscebjy`) |
| Look of the Explorer | Talmo format: https://demo.codeandchill.store/talmo/ |
| Weave "Beban kerja" TV slide | Stays separate for now |

### Decided (2 Dec 2026): planning moves into Weave

The questions and answers are in `GANTT_RESEARCH.md` §7. In short: Weave becomes the **master of the plan** (dates, links, constraints, allocated hours). The workbook and MS Project become the **import**: each upload shows what differs, and a planner takes it over with **"Sync dari MPP"**. Only badges with the new **planner** right edit. Full spec: §13.

## 1. Where the data comes from

```
Uploader (badge 2), signed in to Weave        Weave Supabase (xfbvrndsolancoscebjy)            Readers
weave …/proyek/upload                    ──►  ph_* tables (one snapshot per upload)     ──►  TV: dashBoc/project/index.html
picks Project_Hour_Tracker*.xlsx               rpc ph_upload()        (signed in + access)       rpc ph_dashboard_tv()  (publishable key)
browser reads the INPUT cells (exceljs)        private.ph_calc()      all the maths       ──►  Explorer: weave …/proyek (management)
and sends them as JSON                                                                         rpc ph_explorer(filters)
```

- ~~The Excel workbook stays the **master**.~~ *Changed 2 Dec 2026 (§13): Weave is master of the plan; the workbook stays the source of everything else until §13.9.* Engineers keep filling in Log Harian (Weave can already export it: `lib/logHarian.ts`), Setup and the MS Project export, then upload.
- Each upload is a **full snapshot**. It replaces what the readers see, and the last 10 are kept for rollback and "what changed since last upload".
- The upload sends **only the input cells**. Every number is recomputed in the database the same way as the workbook (§4), so nothing depends on when Excel last recalculated `TODAY()`.
- The workbook's own Ringkasan results are uploaded too, **only to check** the database's numbers against them (§5).
- Same conventions as Weave's existing migrations: `security definer`, `set search_path = ''`, RLS on, `revoke … from anon`, time zone `Asia/Jakarta`. The new file is `supabase/schema-v11-project-hours.sql`.

## 2. What the upload reads (input cells only)

| Sheet | Cells | Goes to |
|---|---|---|
| Setup | C4 hours/day · C5 Waspada % · C6 Kritis % · C7 manual reference date · C9 workdays/week | `ph_settings` |
| Setup | C67 index Sebanding · C68 index Waspada · C69 min % used before judging · C70 overrun alarm % · C61:C65 progress options | `ph_settings` |
| Setup | C16:C35 project names (20 slots) · D16:K35 allocated hours (project × 8 types) | `ph_projects`, `ph_allocations` |
| Setup | C38:C45 work types (8) · C47:C58 PICs (12) | `ph_work_types`, `ph_pics` |
| Log Harian | A6:H2005: Tanggal, Project, Tipe, PIC, Jam, Progress, Selesai?, Catatan | `ph_log` |
| MPP Data | A6:F3005: Unique ID, WBS, Name, Start, Finish, % Complete · E3 export date | `ph_mpp_tasks` |
| MPP Mapping | rows 5–164 (row = 5 + (project−1)×8 + (type−1)): D rule · E:G UID 1–3 · H:I manual dates | `ph_mpp_map` |
| MPP Mapping | **P5:P164 Predecessors** (v24 and later; absent in v23 = no links) | `ph_mpp_map.predecessors` (phase 6, §13.3) |
| Project 1–20 | N10:N17 Remarks | `ph_allocations.remark` |
| Ringkasan Project | U11:U30 Catatan / Tindak Lanjut | `ph_projects.mgmt_note` |
| Ringkasan Project | D11:R30 cached results | `ph_uploads.workbook_check` (comparison only) |
| Planner Timeline | input columns of rows 8+ (project, task, type, PIC 1–3, mode, PIC dates, manual allocated day) | `ph_planner_tasks` (phase 5) |

Empty project slots (allocated 0 and no log rows) are kept but marked inactive. Dates may come as Excel serials or text: parse both, and report rows whose dates can't be read.

**Linking to Weave projects**: on the upload page each workbook project can be linked once to a Weave project (`projects.project_code`). The link is remembered by name, so the Explorer can show the project code and client. Weave's Log Harian export already names projects `"<code> - <name>"` (`sheetProjectName`), so those link by themselves. Short names like `Paragon` are picked from a list once.

## 3. Database (Weave Supabase)

Tables (all except `ph_access` and `ph_project_links` carry `upload_id`; one row in `ph_uploads` per upload, exactly one `is_current`):

| Table | Columns |
|---|---|
| `ph_access` | badge_number, can_upload, can_view, note. Seeded with badge `2` (can_upload, can_view) |
| `ph_project_links` | sheet_name, project_id → `projects` |
| `ph_uploads` | id, uploaded_at, uploaded_by → `profiles`, file_name, file_modified_at, mpp_export_date, counts jsonb, warnings jsonb, workbook_check jsonb, is_current |
| `ph_settings` | hours_per_day, warn_pct, crit_pct, workdays_per_week, index_ok, index_warn, index_min_used, overrun_pct, manual_ref_date, progress_options |
| `ph_projects` | slot 1–20, name, mgmt_note |
| `ph_work_types` | slot 1–8, name |
| `ph_pics` | slot 1–12, name |
| `ph_allocations` | project_slot, type_slot, hours, remark |
| `ph_log` | row_no, work_date, project, work_type, pic, hours_entered, progress, done, note |
| `ph_mpp_tasks` | uid, wbs, name, start_date, finish_date, pct_complete |
| `ph_mpp_map` | project_slot, type_slot, rule, uid1, uid2, uid3, manual_start, manual_finish |

**Who is who (badge numbers)**: badge numbers live in the attendance system, not in Weave. Weave already finds each person in attendance by email (`weave_attendance_day`, run by the attendance sync, which fills `profiles.division`). Add `badge` to that function's answer and save it in a new column `profiles.badge_number` during the same sync. `private.ph_can(kind)` then checks `ph_access` against the signed-in user's `profiles.badge_number`. Until a person's badge is filled, they have no access.

Functions:

| Function | Who can call | Does |
|---|---|---|
| `ph_upload(p jsonb)` | authenticated + `ph_can('upload')` | validates, inserts a snapshot in one transaction, makes it current, keeps the last 10, returns counts, warnings and the check table |
| `ph_set_current(upload_id)` | authenticated + `ph_can('upload')` | rollback to an earlier upload |
| `private.ph_calc(upload_id, ref_date)` | nobody directly | all of §4: one row per project × work type, plus PIC-day rows |
| `ph_explorer(p jsonb)` | authenticated + `ph_can('view')` | filtered payload for the Explorer (§7) |
| `ph_dashboard_tv()` | anon (publishable key) | the fixed TV payload (§6), PIC names included |
| `ph_access_list()` / `ph_access_set(…)` | Weave admin | manage the badge list from Weave's admin page |

## 4. Calculation rules (must give the same numbers as workbook v23)

**Reference date** = Setup C7 if filled, otherwise today in Asia/Jakarta. The Explorer can pick another date ("as of").

**Per log row**
- Effective hours = Jam if filled, else hours/day (only when date, project and type are filled).
- PIC-day total = sum of effective hours for that PIC on that date.
- Flag: no PIC → `Tanpa PIC`; total > hours/day → `BENTROK (overload)`; PIC has another project×type that day → `Multi-task`; else `OK`.

**Plan dates (MPP Mapping)**: S/F = start/finish of the UID's task.
`Task` S1–F1 · `Paruh 1` S1 to S1+⌈(F1−S1+1)/2⌉−1 · `Paruh 2` S1+⌈(F1−S1+1)/2⌉ to F1 · `Rentang` min(S1..S3) to max(F1..F3) · `Manual` H–I · `Kosong` none. If a UID is not found, there is no date and the status is "UID tidak ditemukan".

**Per project × work type**
- Actual = Σ effective hours · Remaining = Allocated − Actual · % used = Actual ÷ Allocated
- Status: `Selesai` if any row has Selesai = Ya or Progress = 100%; else `Berjalan` if Actual > 0; else `Belum Mulai`
- Quota alert: `OVER QUOTA` > 100% · `Kritis` ≥ crit_pct · `Waspada` ≥ warn_pct · `Aman` (`-` when Allocated = 0)
- PIC (last entry), number of PICs, first/last log date, man-days = Actual ÷ hours/day
- Actual Start = first log; Actual Finish = latest date with Ya or 100% (only when Selesai)
- Status Start / Finish: `Terlambat N hr` / `Terlambat N hr (belum mulai | belum selesai)` / `Tepat waktu` / `Belum jatuh tempo` / `-`
- Progress = 1 if Selesai, else the highest Progress logged · Earned = Allocated × Progress
- Index = Earned ÷ Actual (only when progress was entered) · EAC = Actual ÷ Progress · Projection = EAC − Allocated
- Progress vs hours: `Belum mulai`, `Progress tanpa jam (cek log)`, `Jam tanpa allocated`, `Progress belum diisi`, `Belum dinilai (jam < 10%)`, `Sebanding` ≥ index_ok, `Waspada` ≥ index_warn, else `Tidak sebanding`

**Per project**
- Progress = Σ(Progress × Allocated) ÷ Σ Allocated · Index = Σ Earned ÷ Σ Actual over types with progress entered
- EAC = Σ type EAC + Allocated of types with no hours yet (shown as `-` if a type with hours has no EAC)
- KRITIS alarms: total over quota · any type OVER QUOTA · index Tidak sebanding · projection > overrun_pct × Allocated
- WASPADA alarms: any type Kritis · index Waspada · any type Tidak sebanding · any late start/finish · any BENTROK log entry · any type with hours but no progress · any type with hours but no allocation
- HEALTH: `Tidak aktif` (no allocation, no hours) · `KRITIS` · `WASPADA` · `Belum mulai` · `ON TRACK`, and the alarm list in the same words as the Ringkasan "Poin Alarm"

**Names**: match projects, types and PICs trimmed and case-insensitive (the v23 log has `bagas` once next to `Bagas`). Report every name that only matched after this.

**Known workbook quirk**: the Ringkasan "Remark" column joins the Remarks of rows 10–15 and 17 but **skips row 16 (FAT)**. The database includes all 8. Tell the workbook owner.

## 5. Upload page (Weave `/proyek/upload`, badge 2)

Shown only to `ph_can('upload')`; it uses `exceljs`, which Weave already has.

1. Choose the file. The page reads it in the browser and shows a **preview**:
   - log rows, projects, PICs, MPP tasks, MPP export date
   - **errors** (upload blocked): no Setup or Log Harian sheet, log dates unreadable, a log project/type not in Setup
   - **warnings**: case-only name matches, a log PIC not in Setup, MPP UIDs missing or duplicated, mapping rows without dates, the log nearly full (> 1,900 of 2,000 rows), an MPP export older than 14 days, a workbook project not linked to a Weave project yet
2. Upload. The page then shows the **check table**: for each project, the workbook's Allocated / Actual / Progress / Index / HEALTH / alarm count next to the database's, with ✓ or ✗. Any ✗ is shown in red with both values.
3. Upload history (who, when, file, counts) with **Rollback**.

## 6. TV page (`dashBoc/project/index.html`)

Same frame as the other screens: `theme.css` (Boccard blue), 1920×1024, `?slide=1..6`, refresh every 5 min, keep the last good data on screen, "Belum ada data" before the first upload, and the date of the last upload in the corner. It calls `ph_dashboard_tv()` on Weave's Supabase with the publishable key, the same way `weave/index.html` calls `weave_dashboard`. Add it to `slideshow.html` and to `STATIC` in `tv_server.py`. It may reuse the Explorer's shapes (progress ring, 8-dot stage row, hours-vs-progress bar) in TV colours.

| Slide | Content |
|---|---|
| 1 Ringkasan | KPI row: Allocated, Actual, % used, Progress, Index, KRITIS/WASPADA. Then one card per active project: ring, HEALTH chip, 8 dots, hours vs progress bar, top alarm |
| 2 Proyek | Rotates through active projects (15 s each): 8 work types with allocated vs actual bar, status, quota alert, plan vs actual dates |
| 3 Beban PIC | every Automation person in Weave × weeks: ALL their Weave hours (every project, quotation, training, other; v17 "load"; before v17 the upload PIC list and linked projects only), "cuti n" leave days, last 8 weeks + next 4 planned (on the planned PIC), bentrok days, hours this month; a planned week above capacity is red and the title counts those people; people planned in Rencana without logs still get a row |
| 4 Timeline | Plan bars (MPP) vs actual bars (log) per project × work type, with a line for today |
| 5 Pembaruan | Left: the last plan saves, undos and baselines (14 days) — when, who, project, each moved work type's dates before → after and the shift. Right (hours from Weave): hours today / 7 days, last entry time, per project a 7-day mini bar chart with today's PICs, and the latest log rows. Slide 4 also marks types moved in the last 7 days ("↻ digeser", old position dashed). Needs schema v14 (`ph_dashboard_tv().updates`); before that the slide says so. Added 3 Dec 2026 |
| 6 Tim | The same 31 days as slide 4, one lane per Automation person: an avatar, the name, "n tipe · h sisa", and the work types planned on them in Rencana (Tim). Without a plan, a type goes to the last PIC in the log. A person with nothing in the window gets "tidak ada pekerjaan terjadwal" (room to take work). "+1" marks shared work; work nobody is on goes in "Belum ditugaskan". Slide 3's 4-week estimate also uses the planned PIC, with hours shared equally. Needs schema v16 (`ph_dashboard_tv().team`); before that the lanes come from the log only. Added 3 Dec 2026 |
| Story | `project/story.html` + `project/story-scenes.js`, about 136 s, then it loops; restarts from the top each time the slideshow shows it; data every minute. 8 scenes, one idea each, the camera always moving, Barlow (DIN-style) type, motion curves from theme.css (`--ease-out`, `--ease-in-out`): **Pembuka** · **Minggu ini dalam angka** (cards drop, numbers count up) · **Beban tim** (bars rise, capacity line, who logged nothing) · **Portofolio** (tiles drop, rings sweep, spotlight + callout on the project needing most attention) · **Fokus proyek** (big ring + 8 work types) · **Jalur kerja** (that project as a two-storey cutaway: engineering upstairs 1–4, workshop and tests downstairs 5–8; each station is the real object, parts done drawn solid and the rest as a dashed pencil outline, hours run as sparks along the ceiling duct into the stations being worked on; the camera visits each pair while the card beside it explains, then pulls back) · **Tenggat pekerjaan** (two still columns: Terlambat, every overdue unfinished type, newest misses first; Berikutnya, 4 months ahead; each row date, days late / to go, project, type, progress, PIC; 8 Dec) · **Weave · live** (same light/dark theme as the other scenes since 8 Dec: hours today and 7 days, a stacked chart per day per project, the latest entries; on each minute's refresh numbers glide to the new value and new entries slide in and glow once). `?scene=N` holds one scene. Added 7 Dec 2026 |

## 7. Explorer (Weave `/proyek`, management)

### 7.0 One project's page, `/proyek/[kode]` (step H2, 8 Dec 2026)
One call to `ph_project(code)` (schema v19) loads one project, from Weave's own tables, so it works for every Weave project
(planned or not, in the workbook or not). Open for Project Hours viewers and Weave admins. Read-only; Rencana edits.
- Header: number, client, status (Nonaktif / Selesai / Terlambat / Aktif), plan version and baseline date.
- Progress = Σ(approved progress × allocated) / Σ allocated over the 8 work types (the same figure as the TV; `ph-v19.sql`
  checks it), with "Dari PLC 80%, HMI 80% …"; hours used vs allocated; plan window and baseline finish; types late.
- Work types: status, approved progress and a waiting proposal, PIC (planned, else who logged last), plan, baseline
  finish (red when the plan finishes later), hours used / allocated, open signals.
- Timeline without DHTMLX: plan bars filled to their progress (red when past the finish and not done), baseline line, today.
- Other tasks (sub-tasks of a type, other disciplines) as a tree; hours per person over 8 weeks; plan changes of 14 days.
- Hours: every person and discipline, split as `ph_weave_log` splits a line (typed task hours kept, the rest shared).

### 7.0.1 Referensi MS Project on the project page (steps C2 + H4, 8 Dec 2026; schema v20)
- The PM saves the plan as **MS Project XML** (File → Save As → XML Format); a `.mpp` is refused with that instruction.
- The browser reads the file (`lib/projectHours/msproject.ts`): the part of the file that is this project (the summary whose
  name starts with the project number, rule 1; else the planner picks one), the 8 types (Text1 "Weave Tipe" 1–8 first, else
  the type name or a known part of it inside the "… Automation …" design summary; several tasks of one type become one:
  earliest start, latest finish, hours added; sub-tasks are detail), Work hours (else the assignments' work), resources →
  Automation people (unknown names are listed, not guessed), links between types (MS Project lag in working days of 8 h),
  Baseline 0. The preview shows all of it before anything is saved.
- **First import** of a project without a plan: the plan is created from the file (`ph_mpp_import`), the file's Baseline 0
  (or the plan itself) becomes baseline R0; the change log says `seed` with source `mpp`.
- **Later imports**: stored as a proposal; the card lists the types where the file differs (dates, hours, PIC) and a
  planner ticks the rows to take over (`ph_mpp_sync`): one batch with reason `mpp_sync`, the links into those types become
  the file's, and a new baseline is recorded. Everything else in the plan stays Weave's (Rencana).


### 7.1 Look: the Talmo format

Studied on 1 Dec 2026 from the live demo (Studio, Projects, project drawer, Team, Planner, Reports). Talmo is a **paid template** from codeandchill.store. We rebuild its *format* in Weave's own React code (layout, spacing, components, monochrome palette); we don't copy its code, images or text. If you want its actual source files, buy its licence first.

The look is used **only inside `/proyek`**, under a `.ph` wrapper, so the rest of Weave keeps its current indigo style. Light and dark, like Weave.

| Token | Value (light) | Use |
|---|---|---|
| ground | `#e5e5e2` | page background (warm grey) |
| card / card-2 | `#f2f2f2` / `#ededed` | cards / inner wells and rows |
| ink | `#0a0a0a` | text, the **one black "hero" card** per screen, active pill, primary button |
| on-ink / on-ink-muted | `#f4f4f4` / `#a4a4a4` | text on the black card |
| muted | `#575655` | secondary text |
| line | `#08080813` | hairlines |
| radius | 28 / 24 / 14 / 10 px | page cards / cards / tiles / chips; pills fully round |
| shadow | `0 1px 1px #08080808, 0 16px 32px -22px #0808084d` | cards |
| font | Urbanist 400–700 (self-hosted), 14 px base; titles 34–37 px, weight 600, letter-spacing −0.025em | |
| status | red `KRITIS` · amber `WASPADA` · green `ON TRACK` · grey `Belum mulai` | **only** on chips, dots and bar fills; everything else stays monochrome |
| motion | `cubic-bezier(.22,1,.36,1)`, ~300 ms; rings and bars fill on first view | |

Shared pieces: floating **pill nav** at the top (logo · tabs · search · as-of date · theme · avatar · black **Upload** button); **chips** for filters with counts; **progress ring** with the % inside; **stage dots** (● done ◐ running ○ not started); **thin bars** for hours used, with a note like "18% di belakang progress"; **avatar stacks** with PIC initials; a **right-side drawer** for detail.

### 7.2 Pages (Talmo page → ours)

Nav: **Ringkasan · Timeline · Proyek · Tim · Laporan** (+ **Upload** for uploaders). A filter bar (as-of date, date range, project, work type, PIC, HEALTH) applies everywhere and is kept in the URL.

**Ringkasan** (Talmo "Studio")
```
Ringkasan                                             [as of 30 Nov 2026]  [↑ Upload]
Senin 30 Nov · 6 proyek aktif · 4 KRITIS · data dari upload 30 Nov 08:12

[■ Jam minggu ini ]  [ Pekerjaan berjalan ]  [ Alarm aktif      ]  [ Sisa allocated    ]
[  42 / 280 h ~~~ ]  [ 9  · 3 terlambat   ]  [ 21 · 4 KRITIS    ]  [ 3,184 h dari 3,888]

┌ Minggu ini per PIC (Mon–Fri, blocks = logged project × type) ┐ ┌■ Perlu perhatian ─┐
│ Dina   [Paragon·IO List]      [IFF·PLC]                      │ │ Paragon  KRITIS    │
│ Bagas  [Henkel·T&C ][Egypt·PLC]  ⚠ bentrok Rabu              │ │ 1 tipe OVER QUOTA  │
│ …                                                            │ │ IFF … Henkel …     │
└──────────────────────────────────────────────────────────────┘ └────────────────────┘
[ Progress portofolio 9.3% + per work type + line: actual vs earned h/week ]
[ Proyek aktif: name · ●●●◐○○○○ · % · plan finish ]   [■ Upload terakhir: file, who, MPP date ]
[ Siapa masih ada ruang: PIC hours this week vs 40 h ]   [ Log terbaru: last 5 entries ]
```

**Proyek** (Talmo "Projects": the page you pointed to)
- Header: "Proyek", "6 aktif · 3,888 h allocated", buttons **Export** and **Upload**. Tabs **Semua proyek · Log (89)**.
- Search, chips **Semua 6 · KRITIS 4 · WASPADA 2 · ON TRACK 0 · Belum mulai**, sort **Selesai paling dekat / Progress / Allocated terbesar / Alarm terbanyak**.
- A grid of cards, 3 per row. The **most urgent project is the black card** (Talmo's highlighted first card).

```
┌──────────────────────────────┐
│ 2250xxx              ● KRITIS│   code from the linked Weave project
│ Paragon                      │
│ PT … · PIC: Dina, Bagas      │
│ (  6%)  Tahap 2 dari 8       │   ring = project progress
│         IO List & Load List  │   current work type
│         ●◐○○○○○○             │   8 work types
│ ┌ Jam terpakai         24% ┐ │   bar = hours used; fill turns red when hours run ahead of progress
│ │ ▬▬▬▬▬▬░░░░░░░░░░░░░░░░░░ │ │
│ │ 18% di belakang progress │ │   (% used − % progress), or "di depan"
│ └──────────────────────────┘ │
│ (DI)(BA)(IR)     ⚑ 30 Jan 27 │   PIC avatars · T&C plan finish, or "Terlambat 6 hr"
└──────────────────────────────┘
```
- Clicking a card opens the **drawer** (Talmo's project panel):
  tiles **Progress · Allocated · Plan finish** → **stage stepper** of the 8 work types (✓ done, ◉ running) → **Jam terpakai** bar "168 of 704 h · 536 h tersisa" → **per-type table** (allocated vs actual, status, quota alert, plan vs actual dates, index) → **Tim** (PICs with hours here) → **Alarm** (the Poin Alarm list, in place of Talmo's "Coming up") → **Remarks** and **Catatan manajemen** → link **Buka halaman proyek** (full page with a burn-up chart: cumulative hours vs earned hours).

**Tim** (Talmo "Team"): tabs **Orang · Kapasitas**
- Orang: one card per PIC (avatar, name, division) with tiles **proyek · pekerjaan · jam** and a load bar against capacity. Clicking a card opens a drawer with a daily heat map, bentrok and multi-task days, and the project mix.
- Kapasitas (phase 5): the Kapasitas PIC sheet: load 4 weeks ahead, spare capacity 1/3/6 months, "bebas mulai", "Cek proyek baru".

**Timeline** (Talmo "Planner")
- A week strip with a day picker; one row per PIC; blocks = logged project × type (solid) and planned work from MPP (outlined, like Talmo's "pencilled"); BENTROK days marked. Right panel: **Hari ini dalam angka** and **Masih ada ruang**.
- Toggle **Timeline | Gantt**: Gantt shows plan vs actual bars per project × work type, with a line for today.

**Laporan** (Talmo "Reports")
- Tabs **Jam tercatat · Progress vs jam · Ketepatan jadwal · Bentrok**; **6 / 12 minggu**; **Export CSV**.
- KPI tiles (the first one black), line chart (hours logged solid, earned dashed), bars by week, and the table **"Jam vs progress per proyek"**: progress bar next to hours-used bar, red where hours outrun progress (Talmo's "Fee burn by project").

**Log** (tab on Proyek): every log row with its computed flag; search, sort, CSV export.

## 8. Build order and checks

| Phase | Deliverable | Done when |
|---|---|---|
| 1 | `schema-v11-project-hours.sql`: tables, access, `ph_upload`, `private.ph_calc`, `ph_explorer`, `ph_dashboard_tv`; `profiles.badge_number` via the attendance sync | the v23 snapshot with reference date **30 Nov 2026** gives exactly the table below; badge 2 can upload, others can't |
| 2 | Upload page `/proyek/upload` | v23 uploads with ✓ on every row; a broken file is refused with a clear message |
| 3 | Explorer v1: `.ph` theme, nav, **Proyek** (cards, drawer, Log tab) and **Ringkasan** | matches the Talmo format on a 1440 px screen, light and dark; management only |
| 4 | Explorer v2: **Tim**, **Timeline**, **Laporan** · TV page + slideshow + deploy | all views follow the filters; TV slides render at 1920×1024 |
| 5 | Kapasitas + Planner; decide on Weave "Beban kerja" | Kapasitas PIC numbers match the workbook |

Acceptance values (Ringkasan Project, v23, reference date 30 Nov 2026):

| Project | Alloc h | Actual h | % used | Progress | Earned h | Index | EAC h | Proj. h | Done | Over/Kritis types | Late | Bentrok | Prog. vs hours | HEALTH | Alarms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Paragon | 704 | 168 | 23.9% | 5.7% | 40 | 0.50 | - | - | 1/8 | 1 | 6 | 5 | Tidak sebanding | KRITIS | 6 |
| IFF | 704 | 164 | 23.3% | 45.5% | 320 | 1.95 | 548 | −156 | 3/8 | 1 | 14 | 5 | Sebanding | KRITIS | 4 |
| Henkel | 536 | 228 | 42.5% | 0% | 0 | - | - | - | 0/8 | 2 | 6 | 7 | Progress belum diisi | KRITIS | 4 |
| Egypt | 536 | 144 | 26.9% | 0% | 0 | - | - | - | 0/8 | 2 | 12 | 4 | Progress belum diisi | KRITIS | 5 |
| Montreal #1 | 704 | 0 | 0% | 0% | 0 | - | - | - | 0/8 | 0 | 11 | 0 | Belum mulai | WASPADA | 1 |
| Montreal #2 | 704 | 0 | 0% | 0% | 0 | - | - | - | 0/8 | 0 | 11 | 0 | Belum mulai | WASPADA | 1 |

Totals: 3,888 h allocated, 704 h actual, 4 KRITIS / 2 WASPADA.

## 9. Security checklist

- [ ] `anon` can execute `ph_dashboard_tv()` only. Calling `/rest/v1/ph_log` (or any `ph_*` table) directly fails with a permission error.
- [ ] `ph_upload`, `ph_set_current` and `ph_explorer` check `ph_access` against the caller's `profiles.badge_number` inside the function. A Weave admin without a listed badge does not get the Explorer by default.
- [ ] A user cannot set their own `profiles.badge_number` (only the sync, as `service_role`). The existing "users update own profile" policy must not allow changing it.
- [ ] The workbook file is not stored, only the parsed inputs. Upload size limit: 10 MB.
- [ ] `ph_dashboard_tv()` returns PIC first names and project data only: no emails, badge numbers or notes from Catatan.
- [ ] No `service_role` / secret key in any page.

## 10. Later / not in scope

- Weave "Beban kerja" TV slide: keeps its demo data; later this data could be its live source (WEAVE_DASHBOARD.md §12.7).
- Weave already holds the hours (`work_logs`) and the 8 tasks with approved progress (v7, v10). Later the Explorer could read hours straight from Weave and need the workbook only for allocations and MPP dates. Not now: the upload stays the source. *Now planned as phase 6f (§13.9).*

## 11. Open items

1. **Management badge list**: you will send it; it goes into `ph_access` (`can_view`).
2. **More uploaders**: same list, `can_upload`.
3. **Linking workbook projects to Weave projects**: confirm the Weave project for Paragon, IFF, Henkel, Egypt, Montreal #1 and #2 at the first upload.
4. **Talmo licence**: only needed if you want its source files rather than our rebuild.

## 12. As built (1 Dec 2026)

**Where**
- Weave branch `feat/project-hours`: `supabase/schema-v11-project-hours.sql`; `lib/projectHours/` (workbook reader, Explorer data helpers); `/proyek` (Ringkasan · Timeline · Proyek · Tim · Laporan), `/proyek/upload`, `/proyek/akses` (Weave admins); a "Project Hours" button in Weave's header for people with access; the attendance sync now fills badge numbers.
- dashBoc: `project/index.html` (TV, 4 slides), in `slideshow.html` and `tv_server.py`; `deploy-weave-preview.ps1` (the preview on the server PC).
- Preview: http://192.168.1.222:8781/proyek (office network), the branch built and run on the server PC.

**Checked**
- Database (`bash scripts/test-ph-sql.sh`, Postgres in Docker): 112 checks. Against workbook v23 at 30 Nov 2026 the database gives Excel's cached value for all 2,647 cells compared (Log Harian I:O, MPP Mapping J:O, Project 1–6 C:AA, Ringkasan D:AL including the Poin Alarm words, Monitoring PIC, row 31) and exactly the §8 table. Hand-worked tests cover the rules v23 does not use (Paruh 1/2, Manual, Waspada/Kritis quota, overrun, over quota total, Multi-task, Tanpa PIC, …). Access: the publishable key gets only `ph_dashboard_tv()`; every `ph_*` table refuses the API roles with a permission error; badge 2 uploads, a viewer badge views, a Weave admin without a badge gets no Explorer.
- Weave: 262 unit tests, type check, production build. The pages were walked through in a browser against a local copy of the API with the v23 data (upload, check table ✓ on every project, every tab, drawer, light and dark, phone width).
- TV: the 4 slides at 1920×1024, light and dark. `ph_dashboard_tv()` answers in ~0.15 s on v23.

**Decisions taken while building** (also in the build ledger)
- Badge numbers are in their own table `profile_badges` (no API access at all), not a `profiles` column: every signed-in user can read `profiles`, and "users update own profile" would have let a user give themselves badge 2.
- Added functions the pages need: `ph_my_access`, `ph_upload_page`, `ph_link_project`, `ph_access_remove`.
- The upload keeps Setup C8 as Excel last computed it (`check_ref_date`): the check table compares at the date the workbook's own results are for. Live numbers use C7 or today.
- Explorer filters other than "as of" work in the browser (one upload is small); all are kept in the URL.
- "Export" writes .xlsx, not CSV: Indonesian Excel splits CSV on ";" and opens a "," file as one column.
- The burn-up chart is in the project drawer; Weave has no project page to link to.
- Timeline/Gantt in the Explorer uses the workbook's own window: 12 months, 6 back and 6 ahead. The TV Timeline (slide 4) shows the 31 days around today (15 back, 15 ahead, today's WIB date in the middle): one bar per work type whose MS Project plan touches the window, coloured running / starting later / past plan finish and not done / done, with the logged work as a thin line under it (changed 2 Dec 2026).
- TV "next 4 weeks" and the Timeline's outlined blocks are an estimate until phase 5: remaining hours of an unfinished work type spread over its MS Project window, on the type's last PIC.
- The TV's 4 slides join the slideshow by themselves once Weave answers with an upload, and stay out before that.

**Workbook quirks to tell the owner** (the database counts all 8 types)
- Ringkasan "Remark" joins rows 10–15 and 17 of each Project sheet and skips row 16 (FAT).
- Monitoring PIC's job list (Calc!D1413:D1552, 140 rows = 20 × 7) also skips FAT.
- Ringkasan L31 ("Pekerjaan Selesai" total) multiplies by 7 types instead of 8 ("4 / 42").

**To go live**
1. Weave Supabase SQL Editor: `schema-v11-project-hours.sql`, then give badge 2 its badge (command at the top of that file).
2. Attendance Supabase SQL Editor: `weave-attendance-access.sql` again (adds the badge to its answer).
3. Supabase (Weave) → Authentication → URL Configuration → Redirect URLs: add `http://192.168.1.222:8781/**` for Microsoft sign-in on the preview (a password works without it).
4. Upload v23 at `/proyek/upload`, look at the preview, then merge the branch: Vercel puts `/proyek` on weave.web.id.
5. `deploy-server.ps1` sends the TV page and slideshow; the slides appear once step 1 and an upload are done.

## 13. Phase 6: planning in Weave (spec, 2 Dec 2026)

Background, the DHTMLX study and the 14 answers: `GANTT_RESEARCH.md`. Step 6a is built (§13.13); the rest is not. New migration: `supabase/schema-v12-project-planning.sql`.

### 13.1 Who is master of what

| Data | Until now | Phase 6 |
|---|---|---|
| Plan dates per project × work type | MS Project → workbook MPP Mapping (each upload) | **Weave plan**. Seeded by the first upload; later uploads only *propose* changes (§13.5) |
| Links between work types | none | **Weave plan**, seeded from MPP Mapping column P (v24) |
| Constraints, manual tasks | none | **Weave plan** only |
| Allocated hours | Setup D16:K35 (each upload) | **Weave plan**, seeded by the upload, same proposal rule |
| Who works on a type (PIC) | names in the log / Setup | **Weave users** on the plan, seeded by matching workbook PIC names once |
| Hours logged, progress | Log Harian in the upload | unchanged until phase 6f; then Weave `work_logs` directly (§13.9) |
| Thresholds (Waspada %, index …) | Setup | unchanged (upload) |
| Working days | Setup C9 workdays/week | C9 **minus public holidays** (attendance `holidays`); **leave** per person lowers capacity (§13.6) |

The v11 calculations (§4) keep working. One change: once a project has a plan, they read **allocated hours and plan dates from the plan** instead of the snapshot. Right after seeding the two are equal, so the §8 acceptance table still holds.

### 13.2 Plan rows

- **One plan row per Weave project × work type (8)**. The 8 rows already exist in Weave: the top-level Electrical & Automation `project_tasks` that v10 gives every project, which `work_logs.tasks` and the Log Harian export already use. The plan hangs on those rows (`task_id`), so hours, approved progress and the plan meet on one id.
- A workbook project can be planned only once it is linked to a Weave project (`ph_project_links`, §2). The upload page already asks for the link.
- MPP sub-tasks as plan rows: later (answer 10).

### 13.3 Workbook v24: column P "Predecessors"

On each MPP Mapping row (project × type), work type numbers **1–8 of the same project**, in MS Project's syntax:

| Text | Means |
|---|---|
| `2` or `2FS` | starts after type 2 finishes |
| `2FS+3d` | starts 3 working days after type 2 finishes |
| `3SS` | starts when type 3 starts · `FF` finish together · `SF` finish when the other starts |
| `4FF-1d` | negative lag = overlap (finishes 1 working day before type 4) |
| `3SS;4FF-1d` | several links, separated by `;` (also `,`) |

Per item, case-insensitive: `^\s*([1-8])\s*(FS|SS|FF|SF)?\s*([+-]\s*\d+\s*(d|h)?)?\s*$`. An `h` lag is converted at hours/day and rounded up to whole days. The upload preview reports, per row: unreadable items, a number outside 1–8, a link to itself, a duplicate, and **loops** across the project's 8 types. A row with a problem keeps its other links; the upload is not blocked. A v23 file has no column P: no links, no warning.

`lib/projectHours/parse.ts` reads P only when P4 says "Predecessors". Its "(v23)" messages become "(v23/v24)".

### 13.4 Database (schema v12)

| Table | Columns | Notes |
|---|---|---|
| `ph_access` | + `can_plan` | migration sets `can_plan = can_upload` (answer 6); `/proyek/akses` gets a third checkbox |
| `ph_mpp_map` | + `predecessors text` | raw text of column P, per snapshot |
| `ph_plan_tasks` | `task_id` PK → `project_tasks`, `project_id`, `type_slot`, `start_date`, `finish_date`, `duration_days`, `allocated_hours`, `mode` (auto / manual), `constraint_type`, `constraint_date`, `updated_at`, `updated_by` | dates are what the engine solved and the planner saved |
| `ph_plan_projects` | `project_id` PK, `version`, `seeded_from_upload`, `proposal_upload` | one `version` per project for safe concurrent saves |
| `ph_plan_links` | `id`, `project_id`, `from_task`, `to_task`, `type` (FS/SS/FF/SF), `lag_days` (may be negative), `active` | unique (from, to); no self-link |
| `ph_plan_people` | `task_id`, `profile_id`, `share` (0–1, default equal) | the PICs of a type; several allowed |
| `ph_plan_baselines` | `id`, `project_id`, `taken_at`, `taken_by`, `upload_id`, `tasks jsonb` (task_id, start, finish, hours), `is_current` | every accepted sync adds one; older ones kept (answer 14) |
| `ph_plan_changes` | `id`, `batch_id`, `at`, `by`, `project_id`, `task_id`, `field`, `old jsonb`, `new jsonb`, `reason` (edit / mpp_sync / undo) | history; one batch = one undo step |
| `ph_plan_signals` | `id`, `task_id`, `kind`, `note`, `set_by`, `set_at`, `cleared_by`, `cleared_at` | several open per type at once (answer 12) |
| `ph_calendar_holidays` | `day` PK, `name` | copied from attendance `holidays` by the sync |
| `ph_leave` | `profile_id`, `day`, `leave_type`, `half_day` | copied from attendance `leave_days` by the sync, approved leave only |

Constraint types (MS Project / DHTMLX codes in the data, Indonesian on screen): `asap` (default), `alap`, `snet` start no earlier than, `snlt` start no later than, `fnet` finish no earlier than, `fnlt` finish no later than, `mso` must start on, `mfo` must finish on.

Same rules as v11: no API access to any table; everything through `security definer` functions with `set search_path = ''`.

| Function | Who | Does |
|---|---|---|
| `ph_plan_get(project_id)` | can_view | plan rows, links, people, current baseline, open signals, last 50 changes, `version`, and the **MPP proposal** (§13.5) |
| `ph_plan_apply(project_id, version, changes jsonb)` | can_plan | writes a change set **as one batch**: dates, durations, mode, constraints, links, hours, people. Refused if `version` is stale ("Plan baru saja diubah oleh X, muat ulang"). Bumps `version` |
| `ph_plan_undo(project_id, version)` | can_plan | writes the reverse of the project's last batch as a new batch (`reason = undo`) |
| `ph_plan_sync_mpp(project_id, version, task_ids, upload_id)` | can_plan | takes MPP dates, links and allocated hours of the chosen rows (null = all) from that upload; writes a batch and **a new baseline** |
| `ph_plan_signal_set` / `ph_plan_signal_clear` | can_plan | health signals |
| `ph_calendar(p_from, p_to)` | can_view | working days, holidays, and the leave of the people on plans |

### 13.5 Upload → proposal → "Sync dari MPP"

1. **No plan yet** for a linked project: the upload check shows "Plan baru: 8 tipe, N link". After Upload the plan is **seeded** from it: one batch with `reason = mpp_sync` and the first baseline.
2. **Plan exists**: nothing in the plan changes (Weave wins, answer 5). The upload becomes the project's **proposal**. `ph_plan_get` compares it with the plan per row: start, finish, allocated hours, links added or removed. The Gantt shows a chip "MPP berbeda: 3 tipe" and the drawer a table **Plan Weave | MPP | ambil?**.
3. **Sync dari MPP** (button, planners): take all or the ticked rows → `ph_plan_sync_mpp` → new baseline. Before saving, the engine shows the preview (§13.7): which other types move and the new project finish.
4. A row whose MPP UID is missing ("UID tidak ditemukan") or whose rule is `Kosong` proposes nothing; it never blanks a plan date.

### 13.6 Scheduling engine (`lib/projectHours/schedule.ts`)

Our own TypeScript, no library (GANTT_RESEARCH §1.4). Pure functions with unit tests, run in the browser; 160 rows take milliseconds.

- **Calendar**: a working day has ISO weekday ≤ Setup C9 (5 = Mon–Fri, 6 = with Saturday) and is not in `ph_calendar_holidays`. Durations and lags count working days. Weekends and holidays are shaded on the Gantt.
- **Forward pass**: a task's earliest start is the latest of what its incoming links demand (FS: predecessor finish + 1 + lag · SS: predecessor start + lag · FF: predecessor finish + lag − duration + 1 · SF: predecessor start + lag − duration + 1), then its constraint (`snet`/`fnet` push later, `mso`/`mfo` fix it). Without links an `asap` task keeps its own start (DHTMLX's default, not strict mode), so seeding never moves anything MPP did not move.
- **Backward pass** from the project finish (latest finish of the 8) → latest start/finish. **Total slack** = latest − earliest start in working days; **free slack** to the nearest successor. Slack 0 = **critical path**.
- `manual` rows and finished rows (Selesai / 100 %) are fixed: their dates feed successors but never move (DHTMLX `use_progress`).
- **Conflicts**: a link that cannot be met because of a `snlt`/`fnlt`/`mso`/`mfo` constraint or a fixed row. The constraint wins (DHTMLX "keep"); the link is drawn dashed red and listed with the four remedies of GANTT_RESEARCH §1.2. **Loops** are refused when typed.
- **API** like DHTMLX v10.1: `preview(plan, changes)` → moved rows, new conflicts, finish before → after, nothing saved · `analyze(plan)` → slack and critical path · `solve(plan)` → all dates. `ph_plan_apply` then saves the solved dates of the rows that changed.
- **Forecast** (never saved into the plan): per unfinished type, remaining hours (allocated − actual) ÷ the PICs' available hours per working day after the reference date. Available = hours/day × share, minus leave, minus the hours the same person is planned on other types those days. Gives the "forecast finish" and **"+N hari"** against the plan finish, and feeds the progress line, S-curve and health status.

The server does not re-run the engine. It checks the right, the version, valid working-day dates, `finish ≥ start` and no loops. Planners are trusted with the dates their browser solved.

### 13.7 Editing in the Gantt (planners)

On `/proyek` Timeline → Gantt and in the project drawer. Viewers see the same screen read-only.
- **Drag** a bar to move it; drag its right edge to change the duration. As in MS Project, moving a bar by hand sets `snet` on the new start; the drawer can clear it.
- **Predecessors column** in the grid, typed in the same syntax as workbook column P (`2FS+3d`): the same habit as Excel and simpler than drawing links. Drawing links on the chart comes later.
- **Drawer per type**: dates, duration, auto/manual, constraint + date, allocated hours, PICs (Weave users) with share, signals.
- Every edit first shows a **preview strip**: "3 tipe bergeser · selesai proyek 12 Feb → 17 Feb (+3 hari kerja)" with **Simpan** / **Batal**. One save = one batch = one **Undo** step. History in the drawer: who, when, what, and which batches came from an MPP sync.

### 13.8 Views (order from GANTT_RESEARCH §6)

| Step | View | Reads |
|---|---|---|
| 1 | **Gantt**: zoom week / month / quarter + zoom to fit, today and reference-date lines, plan bar with the **baseline** as a thin grey bar under it, actual (logged) bar, deadline flag at the baseline finish, overrun shaded red with "+N hari", tooltips | plan, baseline, log |
| 2 | **Progress line** at the reference date (expected % from the plan window vs progress per type, bending left when late) · **S-curve** per project and portfolio: planned hours (allocated spread over the plan window), logged hours, forecast | plan, log, forecast |
| 3 | **Critical path** toggle (red bars, dashed slack after each bar) · list of conflicts | engine |
| 4 | **Health signals**: icons per type (set by planners) + deadline status **met / tight / slipping** (met = forecast ≤ plan finish with more than 1 working day to spare, tight = 0–1 day, slipping = after plan finish). Filter "Hanya yang perlu aksi" | signals, forecast |
| 5 | **PIC calendar** (a column per PIC; day / week / month) and the **capacity panel** under the Gantt: a day cell red when planned + logged hours exceed hours/day; leave and holidays greyed | plan people, log, calendar |

Display rules: late = colour **and** a number; each overlay has its own toggle so the default stays calm; one summary line ("Plan saat ini · selesai 17 Feb, +3 hari vs baseline 2 Des").

The TV Timeline slide switches from MPP bars to plan bars with the baseline under them once a plan exists. Same anon rules: no signal notes, no history, no leave.

### 13.9 Attendance calendar, and hours from Weave

- **Attendance**: a new function in the attendance project, `weave_attendance_calendar(p_from, p_to, p_badges text[])` → `{holidays: [{day, name}], leaves: [{badge, day, leave_type, half_day}]}`, approved leave only. Today's `weave_attendance_day` covers one person and one date, too narrow for a calendar. `/api/attendance-sync` calls the new one for 6 months back and 12 ahead for every badge in `profile_badges`, and replaces `ph_calendar_holidays` and `ph_leave` in that window. Same service-key path as today; nothing new is exposed.
- **Phase 6f, hours from Weave** (answer 7): the "actual" side of §4 reads `work_logs` (split per task as `lib/logHarian.ts` does, progress from approved `task_progress_updates`) instead of the uploaded Log Harian. Switched only after both give the same numbers for a full month of real data; until then the upload page shows the two side by side.

### 13.10 Build order (phase 6)

| Step | Deliverable | Done when |
|---|---|---|
| 6a | v12 tables + `can_plan` + column P in the parser and upload preview + seeding (§13.5 step 1) + `ph_plan_get` | v24 with links seeds a plan; loops and unknown numbers are reported; v23 still uploads identically; §8 table unchanged |
| 6b | `schedule.ts` with tests: 4 link types, lag/lead, 8 constraints, manual and finished rows, holidays, slack, critical path, conflicts, loops | hand-worked MS Project cases give the same dates |
| 6c | Gantt step 1 + editing (§13.7) + `ph_plan_apply` / undo / history | a planner moves a type, sees the preview, saves and undoes; a viewer cannot; a stale save is refused |
| 6d | Proposal + **Sync dari MPP** + baselines | a changed MPP upload shows the differences and syncs per row; each sync adds a baseline |
| 6e | Attendance calendar sync + forecast + views 2–5 + TV plan bars | leave and holidays move the forecast; capacity cells match hand counts |
| 6f | Hours from `work_logs` | one month matches the upload |

### 13.11 Security additions

- [ ] Only `can_plan` badges can call the write functions; a viewer's call fails inside the function, not only in the UI.
- [ ] `ph_plan_*`, `ph_calendar_holidays` and `ph_leave` have no API access. Leave types are shown to planners only; viewers see "cuti" without the type.
- [ ] `ph_dashboard_tv()` gets plan dates and the baseline only: no signals, notes, history or leave.
- [ ] Every write records who made it, in `ph_plan_changes`.

### 13.12 Decided (2 Dec 2026)

| # | Question | Decision |
|---|---|---|
| 1 | Plan rows | **On the existing 8 Automation `project_tasks`** (§13.2). `ph_plan_apply` mirrors start, finish and allocated hours into `project_tasks.planned_start / planned_end / budget_hours`; once a project has a plan, the admin page shows those three **read-only** for the 8 rows |
| 2 | Signal kinds | `blocker` · `menunggu_klien` · `keputusan` · `material` · `sdm` |
| 3 | met / tight / slipping | **tight = 0–1 working day** of margin before the plan finish; more = met; after the finish = slipping |
| 4 | Task calendar | Tasks follow the company calendar (workdays + holidays). Leave lowers capacity and the forecast only, it never moves the plan |
| 5 | `can_plan` | **Badge 2 only** for now |

### 13.13 As built: step 6a (2 Dec 2026)

**Where**
- `supabase/schema-v12-project-planning.sql`, which runs after v11. It contains `can_plan`, column P in the snapshot (`ph_mpp_map.predecessors`, `ph_mpp_links`) and all the §13.4 tables. It adds the mirror guard on `project_tasks`, plan seeding (`private.ph_seed_plans`), `ph_plan_get`, and new versions of `ph_upload`, `ph_link_project`, `ph_my_access`, `ph_access_list` and `ph_access_set` (new optional `p_can_plan`).
- `lib/projectHours/predecessors.ts` holds the column P parser and loop detection. `parse.ts` reads P only when P4 says "Predecessors".
- Upload page: a "Link antar tipe" count, column P problems in "Perlu dicek", and a **Plan di Weave** card after upload (new plans, unchanged plans, projects without their 8 tasks).
- `/proyek/akses` has a **Planner** column.

**Checked**
- `bash scripts/test-ph-sql.sh` passes **164** checks. That includes the v23 acceptance run, now through v12's `ph_upload`, with the same 2,647 cells.
- The new checks cover:
  - seeding on upload and on linking;
  - dates, working days and hours;
  - links with their type and lag;
  - the baseline and the history batch;
  - the `project_tasks` mirror and its guard;
  - a later upload leaving the plan alone and becoming its proposal;
  - bad links and loops being dropped;
  - holidays;
  - who can read what (no direct table access);
  - the `can_plan` access list.
- Weave: 274 unit tests, type check and production build.
- Workbooks v23 and v24 (local files) give the same payload. v24's column P is empty, so it has 0 links.

**Decisions taken while building**
- The browser sends column P twice: as typed, and already read (`links`). The database keeps only well-formed links (1–8, not to itself, FS/SS/FF/SF, lag ±365). It re-checks loops before seeding; a project with a loop gets its plan without links, and the upload page says so.
- A work type is matched to its Weave task by name first, then by position 1–8. If the 8 tasks cannot be told apart, no plan is made and the page names the project.
- A project linked after an upload gets its plan straight away, from the current upload.
- The admin page never had fields for planned dates or budget hours, so there is nothing to make read-only in the UI. The database trigger enforces decision 1 for any other way in.
- §13.1's rule that "the v11 numbers read allocated hours and dates from the plan" waits for 6c. Until plans can be edited, the plan equals the upload it was seeded from.

**To go live** (after v11's steps in §12)
1. Weave SQL Editor: run `schema-v12-project-planning.sql`. **Run it before deploying this Weave version**: the Akses page calls `ph_access_set` with `p_can_plan`, which exists only after v12.
2. Redeploy the preview (`deploy-weave-preview.ps1`). Upload v24 with column P filled for one linked project and look at the "Plan di Weave" card.

### 13.14 As built: hours from Weave, auto scheduling and saving (3 Dec 2026)

Decided on 3 Dec: there is no Log Harian in the workbook any more. **The hours come from Weave**, and the scheduling uses
**DHTMLX Gantt PRO's own engine** (the trial now; the licence is still to buy, GANTT_RESEARCH.md). That replaces §13.6's
own `schedule.ts` (6b).

**Where**
- `supabase/schema-v13-weave-hours-scheduling.sql` runs after v12.
- **Hours from Weave (6f)**:
  - `ph_config.log_source` is `weave` by default, or `upload`.
  - `private.ph_weave_log` turns `work_logs` into Log Harian rows, by the same rules as the admin export (`lib/logHarian.ts`):
    - Automation people only, and project lines only;
    - typed task hours are kept, and the rest of the line is shared by the tasks without hours;
    - the PIC is the first name (plus the last initial when two people share it);
    - progress and Selesai? come from steps the PM approved.
  - A task gets its work type from the plan slot, then from its name, then from its position 1–8. A sub-task counts for its top-level task. Only projects linked to the current upload count.
  - `ph_calc_log` reads `ph_log_rows`, so every number follows the switch: Explorer, TV and Rencana. Weave hours show live.
  - The upload's check table runs with `ph.workbook_only`, so it still compares the workbook with itself.
  - The upload page has a **Sumber jam aktual** card. Each side shows its row and hour counts, and uploaders switch it (`ph_log_source_get` / `_set`).
- **Plan feeds the numbers (§13.1)**: `ph_calc_types` takes allocated hours and plan dates from the plan where one exists. `plan_status` is then "Plan Weave". The TV Timeline therefore shows plan dates by itself.
- **Saving (6c)**:
  - `ph_plan_apply(project, version, {tasks, links})` writes one batch. It is refused with a 40001 error when the version is stale.
  - It checks dates, constraints, that links stay inside one project, and loops.
  - It records every field in `ph_plan_changes`, bumps `version` and mirrors `project_tasks`.
  - `ph_plan_undo` reverses the last saved edit; `undo_of` marks the batch it undid.
  - `ph_plan_baseline_take` makes the plan as it is now the current baseline.
  - `ph_calendar(from, to)` returns the holidays.
- **`/proyek/rencana`** (`components/proyek/RencanaGantt.tsx`, `lib/projectHours/rencana.ts`):
  - **Auto scheduling settings:**
    - `apply_constraints`;
    - `gap_behavior: preserve`, so links only push;
    - `use_progress`, so a finished type never moves;
    - `correct_work_time`;
    - the calendar is the workdays from Setup C9 plus `ph_calendar` holidays;
    - `schedule_on_parse: false`, so loading never moves the saved plan.
  - **Anchors**: a row without a predecessor, and every MS Project row, is held on its start by an SNET that is never saved (`anchor`).
  - **Editing**: drag a bar, which sets SNET as in MS Project. Draw links (same project, planned types only). Double-click opens the dialog with dates, duration and **constraint** (8 types, Indonesian labels, no delete).
  - **Jadwalkan otomatis**: `ext.autoScheduling.solve()` over the whole chart.
  - **Preview strip**: "Paragon: 5 tipe bergeser · selesai 22 Jan → 5 Feb (+10 hari kerja)", with **Simpan** / **Batal**. Simpan calls `ph_plan_apply` per project, from `planDiff`.
  - **Toolbar**: **Batalkan simpanan** (`ph_plan_undo`), **Jadikan baseline**.
  - **Jalur kritis** (one project) adds a **Slack** column from `ext.autoScheduling.analyze()`. Negative slack (red) means the saved dates break a link; Jadwalkan otomatis fixes it.

**Checked**
- `bash scripts/test-ph-sql.sh` passes **206** checks. That includes the v23 acceptance run (2,647 cells, unchanged) and `supabase/tests/ph-v13.sql`, which covers:
  - the Weave split (shared and typed hours, leftover, sub-task, other division, leave, training, no task, approved and pending steps, the 0-hour step row);
  - the switch and who may use it;
  - apply, a stale version, loops, bad dates, a task of another project, constraint without a date, viewer and anon refused;
  - undo of dates, constraint, hours and links;
  - baseline and calendar.
- Weave passes 286 unit tests (`planDiff`, `isoDay`, `workdaysBetween` included), the type check and the production build.
- In a browser on a local test page (fake data, in-memory database):
  - Moving Function Analysis by 3 days gave FS+2 successors, skipped holidays 25 Dec and 1 Jan, kept the duration, and showed the preview strip. Simpan sent the right dates, undo restored them, and the constraint survived a reload.
  - Jadwalkan otomatis fixed a negative slack, left finished types and the MS Project-only project alone, and covered 2 projects in one save.
- **246 DHTMLX samples** of the trial were run headless: 236 draw with no error. The other 10 need a backend or a file import.

**Not done**
- Leave per person, resource load and levelling. Levelling needs the separate **DHTMLX Planning Engine** (own licence, own registry; trial up to 50–100 tasks). Its samples load the engine from dhtmlx.com and work.
- Sync dari MPP (6d) and the attendance calendar sync (6e). `ph_calendar_holidays` is empty until 6e, so for now only weekends are off.

**To go live**
1. Weave SQL Editor: run `schema-v13-weave-hours-scheduling.sql` after v12. Hours switch to Weave at once; switch back on the upload page if needed.
2. Redeploy the preview. Without v13 the Rencana page still shows, but Simpan answers with an error.


### 13.15 As built: lanes per person ("Tim"), planned PIC (3 Dec 2026)

DHTMLX's "Team lanes" sample (`samples/50_showcase/12_resource_swimlanes.html`) is its grouping extension, `gantt.groupBy`. Rencana's **Kelompok** switch now has four views:
- **Proyek**: the tree, as before.
- **Tim**: one lane per Automation person (`ph_team()`, schema v15), including people with nothing planned, so free capacity shows. Then a lane for any name that only appears in the Weave log, then "Belum ditugaskan". Each lane header shows an avatar, the name and "n tipe · h sisa" (allocated minus actual, unfinished types). A row goes in the lane of the first person planned on it, else the person who last logged hours on it in Weave.
- **Tipe**: one lane per work type across projects ("n proyek · h sisa").
- **Health**: one lane per health status.

Planners set the **PIC** in the double-click dialog (tickboxes, Automation people only). It shows in the "Belum disimpan" strip ("1 PIC berubah"). Simpan sends it as `people` in `ph_plan_apply`, stored in `ph_plan_people`, field 'people' of the batch. "Batalkan simpanan" undoes it, and the TV's slide 5 lists it ("juga: PIC"). In the PIC column a planned PIC shows in full colour; the last Weave logger shows muted until someone is planned.
Database: `schema-v15-plan-people.sql` (after v14). Tests: `supabase/tests/ph-v15.sql`, plus unit tests for `laneOf` and the people diff.

## 14. Where it runs (state on 4 Dec 2026, from the old NEXT-STEPS.md)

- Migrations v11–v17 are run on the live Weave Supabase; slide 3 shows real Weave workload (checked live 4 Dec 2026).
- Deploy: TV pages with `dashBoc/deploy-server.ps1` (→ 192.168.1.222:8780); Weave preview with `dashBoc/deploy-weave-preview.ps1` (→ 192.168.1.222:8781).
- DHTMLX Gantt PRO runs as the evaluation build: fine on the preview, **not** on live weave.web.id until the PRO licence is bought (REWORK-PLAN A2, G2).
- Names: the upload PIC list is outdated (Alvin = Alfin, Ijen = Ijlaluddin); the TV uses Weave's Automation people. Fixed for good by the alias table (REWORK-PLAN B1–B2).
- Checks: `bash scripts/test-ph-sql.sh` 238 pass; `npm test` 288 pass; `next build` passes.
