---
name: bug-fix
description: Find and fix a bug in an app in this workspace with the smallest safe change, and prove the fix. Use when asked to fix, repair or debug something that crashes, shows wrong values or fails its tests.
---

# Bug fix

1. **Reproduce.** Read the error the operator gave. If you may run commands, run the app's own check once (its tests, or the command that shows the bug). If you may not, say which command would prove it.
2. **Locate.** Read the files the error points to (stack trace, component name, test name) with read, grep and glob. Read the data and the tests before the code that uses them.
3. **Explain** in one or two sentences: the cause, with file and line.
4. **Fix** with the smallest change that removes the cause:
   - change the code, not the tests or the data, unless the operator says the test or data is wrong;
   - no new dependencies, no reformatting of unrelated lines, no unrelated refactors;
   - keep the existing style.
   Each write asks the operator for approval: name the file you are about to change and why.
5. **Verify.** Run the same check again and report the result. For a web app served by Vite, say that it reloads by itself and that the operator can refresh the App preview.
6. **Report:** cause, the change (file and a short diff summary), and the evidence that it works. If something is still wrong, say so plainly.

Never run destructive commands to "clean up" (recursive deletes, `git clean`, resets); the board blocks them anyway.
