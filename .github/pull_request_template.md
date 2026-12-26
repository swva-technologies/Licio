<!--
  Licio pull request.  The rules are in CONTRIBUTING.md and CLAUDE.md.
  Do not paste agent-session URLs anywhere in this body.
-->

## Unit

<!-- The remediation-plan unit, e.g. `SG.9`, or "None". -->

## What changed and why

## Claims introduced or changed

<!--
  One block per claim this pull request adds, changes or removes: a theorem
  statement, a hypothesis, an acceptance threshold, or a public claim in the
  README or SPEC sections 1 to 5.  Write "None." if there are none.

  A theorem nobody can satisfy and a threshold nothing can miss both look like
  progress, so give the claim in full and show that it can fail.
-->

### Name of the claim

- **In full.**  The complete statement with every hypothesis, or the number
  with its unit, its data set and the comparison.  Not a summary.
- **Before.**  What it said until now, or "new".  Say whether it got weaker.
- **Witness or failing fixture.**  For a theorem, an instance that satisfies
  every hypothesis.  For a threshold or a gate, the test that fails when the
  claim is false.
- **Recorded in.**  The document that makes the claim, updated in this pull
  request.  A public claim also has its line in `docs/CLAIMS.md` (give the `CL-`
  number), and a change to who sees or can do what has one in
  `docs/TRUST_MODEL.md`.

## Checks run

- [ ] `pnpm typecheck:ci` and the full `pnpm lint`
- [ ] `pnpm test`, or the projects this touches with the rest left to CI
- [ ] The static gates for what changed (CLAUDE.md, "Pre-commit verification")
- [ ] Documents updated (CLAUDE.md, "Documentation rules")
- [ ] Patch version bumped
