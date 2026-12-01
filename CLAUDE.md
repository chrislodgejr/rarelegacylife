# Rare Legacy Life

## RARE Status page (leads and ads)

The RARE Status page is the one place that shows where Rare Legacy's leads and ads work stands:
https://claude.ai/artifact/PRLcqbDPPoBHLfCLrM11Ag

It is modelled on the SERG Status page: Today (what waits on Chris, in progress, blocked, live, and the weekly leads
and ads table), Ideas, Library (decisions and materials) and History. Its data lives in the page's shared database,
written with the `ArtifactData` tool.

Every chat that works on leads or ads in this repo (the retirement quiz and other forms, landing pages, Google Ads
tags and conversions, the hand-off to Endless One) follows the rules shown under History > "Rules for every RARE chat"
on the page. In short:

1. Read the page before starting. Read `requests` and `inbox` first and mark what you pick up.
2. Keep one `items` document per piece of work, with its `state` (`needs-chris`, `in-progress`, `blocked`, `live`, `done`).
3. Record decisions in `decisions`, documents in `materials`, and weekly numbers in `ads`
   (`week`, `source`, `spend`, `clicks`, `leads`, `booked`, `note`).
4. Before stopping, add one `log` line and rewrite `status/now`, even if nothing shipped.
5. Plain words only. No secrets, keys, or lead names, emails or phone numbers on the page.
