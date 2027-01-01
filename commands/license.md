---
description: Show SteinWall Pro status (trial, license) or activate a license key, e.g. "/steinwall:license activate SW1....".
argument-hint: "[activate <key> | manage | refresh]"
disable-model-invocation: true
allowed-tools: Bash(node:*)
---
!`node "${CLAUDE_PLUGIN_ROOT}/dist/cli.js" license $ARGUMENTS`

Show the result above to the user. If a referral code is shown, mention that each referred Pro user earns them 14 extra days of Pro. If a purchase link is shown, pass it on unchanged and do not open it or buy anything yourself.
