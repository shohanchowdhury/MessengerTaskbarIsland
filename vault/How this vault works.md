---
tags:
  - moc
---

# How this vault works

A vault is a folder of Markdown files. Obsidian links them. The notes stay readable without Obsidian.

## Rules used here

- One idea per note. If a note needs two unrelated topics, split it.
- Folders stay shallow. Links do the connecting. A note lives in one folder and can be linked from several maps.
- Wikilinks such as [[Architecture]] connect notes. Ordinary Markdown links are for pages outside the vault.
- Properties at the top record status. Tags mark maps and note kinds. They do not replace links.
- Every note points at least one related note, usually in a Related section.
- Rename a note inside Obsidian so inbound links update. A filesystem rename can break them.
- Code, tests, and the Windhawk source stay in the repo. This vault explains them and points at the files. It does not copy the source.

## Why not store everything here

Copying `Form1.cs`, `bridge.js`, and the Windhawk file into notes would drift the first time the code changes. The useful part is the decision, the constraint, and the link to the file that implements it.

Chat contents are also left out. A vault that accumulates message text becomes a second copy of private conversations.

## How coders usually use a vault

The pattern that holds up is a project home, a few maps, short notes for constraints and bugs, and a template for the next bug or decision. Daily scratch notes stay separate from those durable notes. Community plugins are optional. The core app is enough for this project.

## Related

- [[Home]]
- [[Source notes]]
- [Obsidian: how a vault is stored](https://obsidian.md/help/data-storage)
- [Obsidian: internal links](https://obsidian.md/help/links)
