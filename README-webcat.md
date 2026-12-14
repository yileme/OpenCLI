# WebcatCLI — OpenCLI fork with a 云译客 WebCAT adapter

This is a fork of [jackwener/opencli](https://github.com/jackwener/opencli)
(Apache-2.0) that adds **`opencli webcat …`**, a CLI for the 云译客 WebCAT
online CAT editor (`https://webcat-dl.iol8.com`). It lets an AI agent read the
source segments of a translation task and fill in the translations exactly like
the web editor does — over the editor's own JSON API, not screen scraping.

See **[docs/adapters/webcat.md](docs/adapters/webcat.md)** for the full guide.

## Quick start

```sh
npm install && npm run build          # builds dist/ and cli-manifest.json
alias opencli="node $(pwd)/dist/src/main.js"

ego-browser skill                    # follow the installed guide to prepare your TaskSpace/p1
opencli webcat login --space 27        # use your own TaskSpace ID; reuse ego-lite p1
# opencli webcat login --browser chrome  # explicitly opt into a Chrome login window
opencli webcat status                 # shows doc / progress
opencli webcat sentences --filter untranslated --strip-html --out /tmp/seg.jsonl

# … translate /tmp/seg.jsonl with your agent …

opencli webcat fill --file /tmp/translations.jsonl
opencli webcat confirm --filter translated
opencli webcat submit                 # add --yes to actually submit
```

## Commands

`webcat login | open | status | count | sentences | fill | confirm | submit`
— read/write access is enforced per command, `fill` verifies every write by
re-reading, locked segments are skipped unless forced, and `submit` is a
preview unless `--yes`.

The default WebCAT login uses an existing, agent-controlled ego-lite TaskSpace;
it does not launch Chrome or inspect other spaces. See the guide for setup,
connection checks, and explicit Chrome/CDP options.

Everything else in this repository (browser bridge, 170+ site adapters,
skills) is upstream OpenCLI, unchanged. Upstream README: [README.md](README.md) /
[README.zh-CN.md](README.zh-CN.md).
