# Project Hours — where we are (handoff, 4 Dec 2026)

> Superseded by **REWORK-PLAN.md** (4 Dec 2026). Start new chats there.

Start a new chat with: "Read project-tracker/NEXT-STEPS.md and PROJECT_HOURS_DASHBOARD.md, then continue."

## State
- Branch `feat/project-hours` in `project-tracker`. **Nothing committed.**
- Migrations v13–v17 have been run in Supabase; slide 3 shows real Weave workload (checked live 4 Dec).
- Names: the upload PIC list is outdated (Alvin = Alfin, Ijen = Ijlaluddin); the TV uses Weave's Automation people.
- DB tests: `bash scripts/test-ph-sql.sh` (238 pass). Unit tests: 288 pass. `next build` passes.
- DHTMLX Gantt PRO is an evaluation licence: OK on the preview (192.168.1.222:8781), **not** on live weave.web.id until bought.

## Built
| Where | What |
|---|---|
| Weave `/proyek/rencana` | DHTMLX Gantt, auto-scheduling, lanes Proyek / Tim / Tipe / Status, PIC picker (Automation only), undo, baselines |
| TV slide 1–2 | Overview, per-project |
| TV slide 3 Beban PIC | every Automation person, all Weave hours (v17), leave days, 8 weeks + next 4 weeks estimate on planned PIC; red over capacity; planned-only people get a row |
| TV slide 4 Timeline | 31 days, ghost bar + "↻ digeser" for moved plans |
| TV slide 5 Pembaruan | Weave hours today / 7 days, latest logs, plan changes |
| TV slide 6 Tim | one lane per Automation person, "+1" shared, "Belum ditugaskan" (full data after v16) |

## Deploy
- TV pages: `dashBoc/deploy-server.ps1` (→ 192.168.1.222:8780)
- Weave preview: `dashBoc/deploy-weave-preview.ps1` (→ 192.168.1.222:8781)

## Next candidates (pick one per chat)
1. Assign PICs in Rencana (Tim view), then check slides 6 and 3 fill (the 4-week estimate is empty until then).
2. Rencana: drag a bar between Tim lanes to reassign the PIC.
3. Rencana: capacity warning when assigning a PIC already over 40 h/week (same estimate as TV slide 3).
4. Commit the branch in logical commits; plan the merge to main (without the trial DHTMLX on live).
5. Decide on the DHTMLX licence before anything goes to weave.web.id.
