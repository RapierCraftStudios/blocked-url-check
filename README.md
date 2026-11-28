# Blocked URL Check

A GitHub Action that checks the links in your docs and tells **dead** links apart from links that are **reachable but answer with a bot challenge**.

Link checkers that look only at the status code report a 403 or a challenge page as broken, so teams end up disabling them or ignoring failures. This action classifies every link as:

| Status | Meaning |
| --- | --- |
| `ok` | The link answered with a normal 2xx response. |
| `dead` | DNS failure, timeout, 404, 410, or 5xx after retries. |
| `blocked` | The site answered with a challenge or WAF response. The detected vendor is reported when known. |
| `redirected` | The link resolved, but at a different URL. |

The job fails only on `dead` links. Set `fail-on-blocked: true` to fail on blocked links too. It needs no account and no API key, and it never tries to get past a challenge: v1 only extracts, classifies and reports.

## Usage

### 1. Check a docs repository

```yaml
name: links
on: [push, pull_request]
jobs:
  links:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/cache@v4
        with:
          path: .blocked-url-check-cache.json
          key: blocked-url-check-${{ github.run_id }}
          restore-keys: blocked-url-check-
      - uses: RapierCraftStudios/blocked-url-check@v1
        with:
          files: |
            README.md
            docs/**/*.md
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: blocked-url-check-results
          path: blocked-url-check-results.json
```

### 2. Only the files changed in a pull request

```yaml
on: pull_request
jobs:
  links:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - id: changed
        run: |
          {
            echo 'files<<EOF'
            git diff --name-only --diff-filter=AM "origin/${{ github.base_ref }}...HEAD" -- '*.md' '*.html'
            echo EOF
          } >> "$GITHUB_OUTPUT"
      - uses: RapierCraftStudios/blocked-url-check@v1
        with:
          files: ${{ steps.changed.outputs.files }}
```

### 3. Weekly scheduled run that also fails on blocked links

```yaml
on:
  schedule:
    - cron: '0 6 * * 1'
jobs:
  links:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: RapierCraftStudios/blocked-url-check@v1
        with:
          files: '**/*.md'
          fail-on-blocked: true
```

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `files` | | Newline-separated globs of Markdown or HTML files. |
| `urls` | | Newline-separated URLs to check as well. |
| `ignore-file` | `.blocked-url-check-ignore` | One URL prefix per line. `*` is a wildcard, `re:` starts a regular expression, `#` starts a comment. |
| `fail-on-blocked` | `false` | Also fail the job on blocked links. |
| `concurrency-per-host` | `1` | Simultaneous requests to one host. |
| `host-delay-ms` | `1000` | Minimum delay between requests to one host. |
| `retries` | `2` | Retries for network errors, 5xx and 429. |
| `timeout-ms` | `15000` | Per-request timeout. |
| `cache-path` | `.blocked-url-check-cache.json` | Result cache. Persist it with `actions/cache` so reruns do not hit hosts again. Dead links are never cached. |
| `cache-ttl-hours` | `168` | How long a cached result is reused. |
| `results-path` | `blocked-url-check-results.json` | JSON results. Upload it with `actions/upload-artifact`. |

Outputs: `ok`, `dead`, `blocked`, `redirected`, `results-path`. A summary table is written to the job summary.

## Development

```sh
node --test test/*.test.js
```

Tests use recorded response fixtures and never touch the network. Vendor signatures live in `src/signatures.json`.

## License

MIT. Built by the team behind [AlterLab](https://alterlab.io/?utm_source=github-marketplace&utm_medium=readme&utm_campaign=blocked-url-check).
