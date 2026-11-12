# The business demo

A live demo for the business: two clinic systems (emblaEMR and ClinicBuddy) connected to one Business Central, with
HIPAA and GDPR principles built in. The goal is approval for a pilot with one Scandinavian clinic.

| | |
|---|---|
| **Slide deck** | [emblaEMR: Clinic to BC Demo](https://claude.ai/artifact/2qqxkMyfCxW5q7EdYxpsey): 10 slides on claude.ai, with speaker notes. Private until shared from its Share menu |
| **Script** | [DEMO.md](DEMO.md): preparation, three acts click by click, what to say, fixes, likely questions |
| **Slide sources** | [slides/](slides/): a copy of the deck's files (`deck.json` + one HTML file per slide), taken 12.11.2026. The deck on claude.ai is the master; this copy is a backup |

## The slides

| # | Id | Slide |
|---|---|---|
| 1 | `cover` | One back office for every clinic system |
| 2 | `problem` | Every clinic we buy brings its own system |
| 3 | `concept` | Clinic systems stay local, the back office is shared |
| 4 | `services` | Nine services that mirror the real landscape (Synthea named here) |
| 5 | `demo` | Three acts: new patient → BC job; Scandinavian visit with an unknown code; BC goes down |
| 6 | `trust` | Designed around HIPAA and GDPR principles |
| 7 | `ai` | AI does the paperwork, the clinician decides |
| 8 | `usecases` | Six things the same foundation makes possible ("Shown today" / "Next") |
| 9 | `proven` | The pattern works. Next, the real systems |
| 10 | `ask` | Let's pilot it with one Scandinavian clinic |

## The demo in one line per act

1. **Front desk registers a patient**, a CPO orders and delivers a prosthesis, BC invoices by itself (emblaEMR → BC).
2. **A ClinicBuddy visit with an unmapped article** is parked, Finance maps the code in BC, the case finishes by itself.
3. **Half of all BC calls fail**, the clinic keeps working, nothing is lost or booked twice.
