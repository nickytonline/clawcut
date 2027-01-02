# Native development data

These tables let a clean checkout launch the Blood editor without installing Node or npm packages. The entity names come from character-entities 2.0.2. The public suffix rules, including private domains and exceptions, come from tldts 7.6.10. See [NOTICES](NOTICES). The skill definitions come from Clawcut’s three bundled SKILL.md files. The network configuration uses the same public destinations and sandbox images as the reference build. The watcher reads the current sandbox policies and guest request script directly from the source tree.

When those inputs change, run `mise exec -- npm run build:blood` with the locked development dependencies installed, then run `mise run watcher:refresh` to update the data from that build. Inspect the diff, including any changes to permissions and built-in instructions. CI compares these tables with the reference build.
