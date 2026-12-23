# Workflows

## Compare resource usage

Run `mawe status --json`. Join data.processes to data.instances by profileId. Filter to the requested app, sum available process metrics per ID and report sampledAt. Keep missing metrics distinct from zero.

## Start and focus

Run `mawe instance list --app chatgpt --json`. If already running, focus directly. Otherwise use `mawe instance start ID --wait --json` then `mawe instance focus ID --json`. Running does not imply a valid sign-in.

## Changes

For a proxy change, preview with `mawe proxy set ID --mode direct --dry-run --json`. Confirm the chosen routing matches the request. Repeat without --dry-run and add --interactive. Check with `mawe proxy get ID --json`. Ask before interrupting an active session to apply a restart.

Removing a default source hides it and disables maintenance. Restore with source show and explicitly check the schedule. Removing a stopped independent profile unregisters it and leaves files in place. Never delete remaining files as part of unregistering.

## Migration

Choose export, import or update-login based on the user's goal. For export and login replacement, first check that the target is stopped. Hand off to the local UI with --interactive. Report formOpened as a pending user step. Keep passwords and paths local. Confirm the final state with the user or a new inventory query.
