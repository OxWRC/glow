# AWS Spin-out Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the AWS deployment tooling (with git history) into the sibling repo `glow-deploy-aws`, then remove it and every reference to it from `glow`.

**Architecture:** `git filter-repo` on a throwaway clone of `glow` keeps only the AWS paths (paths unchanged, so workflows keep working), which is pulled into the empty `glow-deploy-aws` repo. Then `glow` deletes those paths and rewrites docs that point at them.

**Tech Stack:** git, `uvx git-filter-repo`, uv/pytest, npm (GUI frontend tests).

**Spec:** `docs/superpowers/specs/2026-10-20-portable-core-deployment-design.md` (section "AWS spin-out (first step)" and "Deletions (after spin-out)")

## Global Constraints

- `glow` repo: `/home/matt/oxrse/glow/glow`, branch `main`, commit directly to `main`.
- Sibling repo: `/home/matt/oxrse/glow/glow-deploy-aws` (already `git init`ed, branch `main`, no commits, no remote). Do not add a remote or push.
- Last `glow` commit compatible with the AWS tool: `6d6048b` (described as `v0.1.4-152-g6d6048b`).
- Paths moved (keep identical paths in the new repo): `deploy/aws/`, `.github/workflows/gui-release.yml`, `.github/workflows/deploy-aws-tests.yml`, `.github/workflows/terraform.yml`, `.github/scripts/build-appimage.sh`.
- Do NOT touch in this plan: API/dashboard Cognito/S3 code, `compose.yml` env vars, `deploy/.deploy/` (later plans own these).
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- Untracked/ignored files in `deploy/aws` (e.g. `terraform/.terraform/`, `.venv`, `.pytest_cache`) must not be committed to the new repo and must not block the history extraction.
- The new repo's tests must pass standalone (no dependency on files left behind in `glow`); if a test reads a path outside `deploy/aws`, record it in the README as a known coupling rather than copying more of `glow`.
- `glow` CI workflows left behind must not reference deleted paths (a dangling `deploy/aws` path filter breaks CI silently).
- Docs in `glow` must still tell a reader where AWS deployment went.

---

### Task 1: Extract AWS tooling with history into `glow-deploy-aws`

**Files (in `/home/matt/oxrse/glow/glow-deploy-aws`):**
- Create (via history import): the five moved paths above
- Create: `README.md`

- [ ] **Step 1: Make a filtered throwaway clone**

```bash
SCRATCH=$(mktemp -d)
git clone --no-local /home/matt/oxrse/glow/glow "$SCRATCH/glow-filtered"
cd "$SCRATCH/glow-filtered"
uvx git-filter-repo --force \
  --path deploy/aws/ \
  --path .github/workflows/gui-release.yml \
  --path .github/workflows/deploy-aws-tests.yml \
  --path .github/workflows/terraform.yml \
  --path .github/scripts/build-appimage.sh
```
Expected: `git log --oneline | wc -l` > 1 and `git ls-files | cut -d/ -f1-2 | sort -u` lists only `.github/...` and `deploy/aws`.

- [ ] **Step 2: Pull into the sibling repo**

```bash
cd /home/matt/oxrse/glow/glow-deploy-aws
git pull "$SCRATCH/glow-filtered" main
```
Expected: `git log --oneline | head` shows imported history; `git status` clean.

- [ ] **Step 3: Run the moved tests standalone**

Run: `cd deploy/aws && uv run pytest -q`
Expected: PASS (same count as running in `glow` before the move; record that count first with the same command in `/home/matt/oxrse/glow/glow/deploy/aws`).

Run: `cd deploy/aws/src/glow_deploy/gui/frontend && npm ci && npm run check && npx tsc -p tsconfig.test.json && node --test "test/*.test.js"`
Expected: PASS. If anything fails, compare with the result in `glow` before concluding; failures that also happen in `glow` are pre-existing — note them in the README, don't fix.

- [ ] **Step 4: Write `README.md`**

Contents (prose, concise):
- What this is: AWS deployment tooling (CLI, GUI, Terraform, Packer) for GLOW, split out of `OxWRC/glow` on 2026-10-20 with history.
- **Compatibility:** works only against `glow` commit `6d6048b` (`v0.1.4-152-g6d6048b`) and earlier: the Cognito/S3/`activate-stack.sh` era. It will not work with the portable core until reworked to provision a VM (SSM-only, no SSH) and run `glowctl`.
- Usage: link to `deploy/aws/README.md`.
- Paste the AWS-specific sections from `glow`'s `AGENTS.md` ("Release Tagging" and "AWS Deployment (Recommended)") and `DEPLOYMENT.md` (AWS parts) under a "Background (from glow)" heading, verbatim.
- Known couplings: anything found in Step 3, plus: the runner checks out the `glow` repo and runs `deploy/aws/runtime/activate-stack.sh` from that checkout.

- [ ] **Step 5: Commit**

```bash
git add README.md
git commit -m "docs: add README for split-out AWS deployment repo"
```

- [ ] **Step 6: Clean up** `rm -rf "$SCRATCH"`.

### Task 2: Remove AWS tooling and references from `glow`

**Files (in `/home/matt/oxrse/glow/glow`):**
- Delete: `deploy/aws/`, `.github/workflows/gui-release.yml`, `.github/workflows/deploy-aws-tests.yml`, `.github/workflows/terraform.yml`, `.github/scripts/build-appimage.sh` (and `.github/scripts/` if then empty)
- Modify: `.gitignore:266` (drop `deploy/aws/scripts/tag-glow-volumes.sh`), `AGENTS.md`, `DEPLOYMENT.md`, `README.md`, `CONTRIBUTING.md`, `odk-forms/README.md`, `development/agents/MOCK_DATA.md`, `compose.yml:27`, `compose.demo.yml:1-2`, `compose.test.yml:58`

**Interfaces:** Consumes Task 1 (history must exist in `glow-deploy-aws` before deletion).

- [ ] **Step 1: Confirm Task 1 landed** — `git -C /home/matt/oxrse/glow/glow-deploy-aws ls-files deploy/aws | wc -l` matches `git -C /home/matt/oxrse/glow/glow ls-files deploy/aws | wc -l`. Stop if not.

- [ ] **Step 2: Delete moved paths** with `git rm -r`.

- [ ] **Step 3: Rewrite references** (no reference to `deploy/aws`, `gui-v`, the deploy GUI, `glow-deploy`, Terraform, or `--update` may remain outside `docs/superpowers/`):
- `AGENTS.md`: remove "Release Tagging" `gui-v*` namespace (keep `v*.*.*` as the only tag namespace, describing it as the release of the stack), remove "AWS Deployment (Recommended)" and "Terraform `./terraform`" sections. Replace the Deployment section body with: deployment is being rebuilt as a portable Docker Compose package (see the spec path); AWS tooling lives in the sibling repo `glow-deploy-aws`.
- `DEPLOYMENT.md`: remove AWS sections; keep the "Self-Hosted Deployment (Manual)" section; add a top note that this doc will be rewritten for `glowctl` and AWS tooling moved to `glow-deploy-aws`.
- `README.md`: delete the AWS deployment section (around lines 254–295) and replace with a two-line pointer to `DEPLOYMENT.md`; line 167: drop the clause "the deploy tool refuses such `--update`s (see ...)" and replace with "changing them requires a fresh deployment"; line 311: "uploaded to ODK Central at deployment".
- `CONTRIBUTING.md:47-65`: remove the Terraform/deploy commands block.
- `odk-forms/README.md:14`: replace `deploy/aws/runtime/activate-stack.sh` with "the deployment tooling".
- `development/agents/MOCK_DATA.md:305`: delete the line.
- `compose.yml:27`, `compose.demo.yml:1-2`, `compose.test.yml:58`: reword comments to not name `deploy/aws` (e.g. "a real deploy", "applied for demo deployments").

- [ ] **Step 4: Verify no dangling references**

Run: `git grep -nE 'deploy/aws|gui-v|glow-deploy|glow_deploy|terraform' -- ':!docs/superpowers'`
Expected: no output (mentions of the new repo name `glow-deploy-aws` are allowed; adjust the pattern to exclude it).

Run: `git grep -n 'deploy/aws' .github/`
Expected: no output.

- [ ] **Step 5: Run the remaining test suites**

Run: `cd api && uv run pytest -q`
Expected: PASS (same as before deletion).

Run: `cd dashboard && npx tsc && npm run build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A deploy .github .gitignore AGENTS.md DEPLOYMENT.md README.md CONTRIBUTING.md odk-forms/README.md development/agents/MOCK_DATA.md compose.yml compose.demo.yml compose.test.yml
git commit -m "chore: move AWS deployment tooling to glow-deploy-aws"
```
