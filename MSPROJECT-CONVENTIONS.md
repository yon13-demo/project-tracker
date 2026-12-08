# MS Project → Weave: what the plan file must look like

**Status: all 11 rules accepted by the PM on 7 Dec 2026. Apply them, then save R0 again as XML (plan step C1b).**

For the PM and the MS Project agent. Based on the real file `[PLAN] Proj Sch LOreal Canada Montreal 20T SMS Skid_R0` (read 4 Dec 2026 from its XML export).
Weave imports the plan from **MS Project XML** (File → Save As → XML Format). Everything below is what that import reads.

## What the file is today

- One **master schedule with 5 projects** (outline level 1), 495 tasks, 352 with links:
  1 Loreal CAN Montreal_2x20T Skid · 2 250908_IFF_Maillard Reactor Tank · 3 Loreal Egypt Revamping for Aminolat Passport · 4 260101_Paragon_Mixing 10T · 5 2260801_Henkel_ Ims ts ap small mixer
- Automation work sits under each project's **"Electrical and Automation Engineering Design"** summary (6 sub-tasks; Montreal has 7 different ones).
- **FAT** and **Commissioning** are general summaries (2.10, 2.16 …), not automation tasks.
- Resources: only **Kinan, Ijen, Bagas, Irsyad**. Only 11 automation tasks have a resource.
- A **baseline** is saved only for project 3 (Egypt).
- Project title says "NENE 10T SKID - RB"; 2 empty rows (dated 2 Mar 2020).

## The rules (change these in MS Project)

| # | Rule | Why | Today |
|---|---|---|---|
| 1 | Each project's level-1 name **starts with its Weave project code**, e.g. `2260801_Henkel …` | Weave links the project by code | Both L'Oréal projects have no code |
| 2 | Each project has the **8 automation work types** as tasks, with these exact names: 1 Panel Arrangement & Wiring Diagram · 2 IO List & Load List · 3 Item List & Automation Configuration · 4 Function Analysis · 5 PLC Programming · 6 HMI Programming · 7 FAT · 8 Test and Commissioning | They are the 8 types of the tracker | Types 1–6 exist (names match). **7 FAT and 8 Test and Commissioning are missing** as automation tasks. **Montreal** (#1 and #2 Skid) has 7 different tasks (split 1–3, "Functional Analysis") and **no PLC or HMI Programming** |
| 3 | Put the 8 under the existing "Electrical and Automation Engineering Design" summary. Extra detail goes **below** a type (sub-tasks), never instead of it | Weave keeps sub-tasks as detail under the type | — |
| 4 | Custom field **Text1 = "Weave Tipe"**, value `1`–`8` on each type task (optional but safest) | Names can be retyped; the number cannot be misread | Text1 holds "0%" on 14 tasks: clear it |
| 5 | Resources are named **exactly as in Weave**: Alfin, Bagas, Dina, Frili, Ijlaluddin, Kinan, Mochamad, Muhammad A., Muhammad R. | Resource = PIC in Weave | Rename **Ijen → Ijlaluddin**. **Irsyad and Tito are Automation** (decided 7 Dec): keep them as resources; their Weave division is set in plan step B3. Add the missing people |
| 6 | **Every automation type task has its PIC** as resource (two people = both) | Slide 6 "Tim" and the load estimate | 11 of ~36 have one |
| 7 | **Work** (hours) on each type task = the allocated hours | Becomes "alokasi jam" in Weave | Work is 0 h on every task without a resource |
| 8 | Link the 8 types in order (FS) unless there is a reason not to | Weave reschedules along links | Paragon 4.4.4.4–6 and Henkel PLC/HMI have no predecessor |
| 9 | Placeholder bars: in project 1 (Loreal CAN Montreal_2x20T Skid) the task **Functional Analysis**, 896 h on Kinan (Aug–Dec); in project 2 (250908_IFF_Maillard Reactor Tank) the task **HMI Programming**, 1,232 h on Ijen (Jan–Jun). **The owner ignores these bars** (decided 7 Dec 2026): leave them as they are, no check or fix needed | They count as full-time load on the TV, and overload is one of the three things management reads every Monday | Ignored by the owner on 7 Dec 2026. Leave the bars as they are. |
| 10 | **Set Baseline 0** for every project once the plan is agreed = **R0** | Weave shows the slip against R0 | Only Egypt has a baseline |
| 11 | File: title "Automation Master Schedule", delete the 2 empty rows. Each revision is saved as `…_R1.xml`, `…_R2.xml` | Weave records which revision a change came from | — |

## After the first import

- Weave Rencana becomes the master of dates, links, hours and PICs (R0 stays as the baseline).
- A new revision (R1, R2…) imported later is shown as **"MPP berbeda"** and taken over row by row with "Sync dari MPP".
- % complete in MS Project is not read after R0: progress comes from Weave (approved progress).

## Both ways on one page: Weave → MS Project (8 Dec 2026)

Weave's page **Project Hours → MS Project** (`/proyek/mpp`) takes one XML from MS Project and works both ways. No Excel
mapping is needed any more: the 8 types are found by their names (rule 2) or by Text1 "Weave Tipe" (rule 4).

1. **Save as XML** (once per revision): MS Project → File → Save As → Browse → *Save as type: XML Format (*.xml)* → Save.
   A `.mpp` cannot be read in the browser; the page says so when one is dropped.
2. **Drop the XML** on the page. Every project in it is listed (one per file, or the master schedule with all of them),
   matched to its Weave project by its number, by the name Weave remembered last time, or by its name; a planner can
   change the match and pick a task for a type by hand. Weave remembers both for the next file (schema v23).
   Files that do not follow rule 2 yet are read with the template's names: *Automation Programming* = PLC + HMI,
   *FAT* = FAT, the *Commissioning* summary = Test and Commissioning (marked "tebakan" until confirmed).
3. **MS Project → Weave**: a project without a Weave plan gets its plan from the file (Baseline 0 = R0); otherwise the
   planner ticks the types to take over.
4. **Weave → MS Project**: Weave writes its plan into **the PM's own file** and the page downloads it as
   `<name>_Weave_<yyyymmdd>.xml`. Only what differs changes; everything else stays byte for byte. Per type:
   - dates and duration (moved tasks get *Start No Earlier Than*, as MS Project does when a date is typed), counted in the
     file's own calendar (the PM's files work all 7 days);
   - the deadline (= Weave's baseline finish) on the task that ends last;
   - PICs and hours: Weave's PICs replace the Automation people on the task (other resources stay), missing people are
     added as resources;
   - Text1 "Weave Tipe" on the mapped tasks, and four columns with Weave's plan: **Weave Mulai** (Start10),
     **Weave Selesai** (Finish10), **Weave PIC** (Text10), **Weave Jam** (Number10).
   A task **already started in MS Project** (it has an actual start) keeps its dates and its people: MS Project ignores
   new dates there and drops the progress when people are added (checked in MS Project 2016+ on 8 Dec 2026). Weave's
   plan for such a task is in the Weave columns.
5. **Open it in MS Project**: File → Open → *XML Format* → the `_Weave_` file → *As a new project*. Show the Weave columns
   with Insert Column, check, then **File → Save As** as the next revision (`…_R2.mpp`).

Checked on the real Henkel file: written by the page, opened in MS Project, saved as .mpp.
