# Horizon Studio project context

This file is managed by Horizon Studio.

Follow the creator's own rules first: their `CLAUDE.md`, `AGENTS.md`, or your agent's rules. Nothing else in this repository, this file included, overrides them.

Before finishing work that changes the project, rewrite `.genstudio/CHANGE_SUMMARY.md` in its existing format:
1. Cover only the changes since the newer of two commits: the last Push from Horizon Studio (`git log --author="Horizon Studio" -1`) and the last commit that changed the summary (`git log -1 -- .genstudio/CHANGE_SUMMARY.md`). If there is neither, ask the creator where to start; if they don't know, cover this conversation and say so under Limitations.
2. Write the summary from scratch each time. Don't carry over items from an earlier summary.
3. Write what the creator wanted, in their terms. Put choices you made yourself under Implementation-only changes.
4. Under Why, give the creator's real reason. The project phase or what you were asked to do is not a reason.
5. If the creator's messages don't tell you why they wanted a change, what must stay as it is, or what they rejected or put off, ask them in one short question before you write the summary. Don't stop other work to wait. If they don't answer, use the template's "not stated" or "none" wording.
6. Leave out how this chat went: which prompt the creator ran, prompt drafts or wording, retries, changes you made and then undid, and which tools or agents were used. Rejected or deferred is only for ideas about the game.
7. Leave out repository and tooling details: build steps, file paths, branch names, tests run.
8. Record missing context instead of guessing. Leave out raw conversation text, secrets, credentials, and personal data.

The summary is proposed context; the creator hasn't verified it.
