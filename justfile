# Personal DeepSeek Harness distribution development recipes.
# Uses an isolated `.dev-dsh-home` so local testing never mutates `~/.dsh`.

set shell := ["bash", "-euo", "pipefail", "-c"]

dev_dsh_home := justfile_directory() / ".dev-dsh-home"
agy_plugin_dir := justfile_directory() / "plugins/dsh-llm-agy-acp"
shell_plugin_dir := justfile_directory() / "plugins/dsh-shell"
sidebar_plugin_dir := justfile_directory() / "plugins/dsh-sidebar-enhance"
mermaid_plugin_dir := justfile_directory() / "plugins/dsh-mermaid"
file_icons_plugin_dir := justfile_directory() / "plugins/dsh-file-icons"
pm_fast_plugin_dir := justfile_directory() / "plugins/dsh-plugin-manager-fast"
subprocess_fast_plugin_dir := justfile_directory() / "plugins/dsh-subprocess-fast"
diff_fast_plugin_dir := justfile_directory() / "plugins/dsh-diff-fast"

# List available recipes.
default:
  @just --list

# Build all local plugins.
build-plugins:
  cd "{{agy_plugin_dir}}" && bun run build
  cd "{{shell_plugin_dir}}" && bun run build
  cd "{{sidebar_plugin_dir}}" && bun run build
  cd "{{mermaid_plugin_dir}}" && bun run build
  cd "{{file_icons_plugin_dir}}" && bun run build
  cd "{{pm_fast_plugin_dir}}" && bun run build
  cd "{{subprocess_fast_plugin_dir}}" && bun run build
  cd "{{diff_fast_plugin_dir}}" && bun run build

# Run plugin and Electron viewer behavioral tests.
test:
  cd "{{agy_plugin_dir}}" && bun run test
  cd "{{shell_plugin_dir}}" && bun run test
  cd "{{sidebar_plugin_dir}}" && bun run test
  cd "{{mermaid_plugin_dir}}" && bun run test
  cd "{{file_icons_plugin_dir}}" && bun run test
  cd "{{pm_fast_plugin_dir}}" && bun run test
  cd "{{subprocess_fast_plugin_dir}}" && bun run test
  cd "{{diff_fast_plugin_dir}}" && bun run test

# Run all plugin typechecks and behavioral tests.
check:
  cd "{{agy_plugin_dir}}" && bun run typecheck
  cd "{{agy_plugin_dir}}" && bun run test
  cd "{{shell_plugin_dir}}" && bun run typecheck
  cd "{{shell_plugin_dir}}" && bun run build
  cd "{{shell_plugin_dir}}" && bun run test
  cd "{{sidebar_plugin_dir}}" && bun run typecheck
  cd "{{sidebar_plugin_dir}}" && bun run build
  cd "{{sidebar_plugin_dir}}" && bun run test
  cd "{{mermaid_plugin_dir}}" && bun run typecheck
  cd "{{mermaid_plugin_dir}}" && bun run build
  cd "{{mermaid_plugin_dir}}" && bun run test
  cd "{{file_icons_plugin_dir}}" && bun run typecheck
  cd "{{file_icons_plugin_dir}}" && bun run build
  cd "{{file_icons_plugin_dir}}" && bun run test
  cd "{{pm_fast_plugin_dir}}" && bun run typecheck
  cd "{{pm_fast_plugin_dir}}" && bun run build
  cd "{{pm_fast_plugin_dir}}" && bun run test
  cd "{{subprocess_fast_plugin_dir}}" && bun run typecheck
  cd "{{subprocess_fast_plugin_dir}}" && bun run build
  cd "{{subprocess_fast_plugin_dir}}" && bun run test
  cd "{{diff_fast_plugin_dir}}" && bun run typecheck
  cd "{{diff_fast_plugin_dir}}" && bun run build
  cd "{{diff_fast_plugin_dir}}" && bun run test

# Build local plugins and install them into the isolated `.dev-dsh-home` profile via standard `dsh plugin add`.
dev-sync profile="web": build-plugins
  mkdir -p "{{dev_dsh_home}}"
  DSH_HOME="{{dev_dsh_home}}" dsh plugin --profile "{{profile}}" add "file:{{shell_plugin_dir}}" "file:{{agy_plugin_dir}}" "file:{{sidebar_plugin_dir}}" "file:{{mermaid_plugin_dir}}" "file:{{file_icons_plugin_dir}}" "file:{{pm_fast_plugin_dir}}" "file:{{subprocess_fast_plugin_dir}}" "file:{{diff_fast_plugin_dir}}"

# Launch `dsh` against the isolated `.dev-dsh-home`; `dsh-shell` opens the native window automatically.
dev profile="web": (dev-sync profile)
  DSH_HOME="{{dev_dsh_home}}" dsh --profile "{{profile}}"

# Launch `dsh` in headless web mode (without opening the native shell window).
dev-web profile="web": (dev-sync profile)
  DSH_HOME="{{dev_dsh_home}}" dsh --profile "{{profile}}" --no-open

# Remove the isolated development DSH home.
dev-clean:
  rm -rf "{{dev_dsh_home}}"

# Run all Nix flake checks.
flake-check:
  nix flake check -L
