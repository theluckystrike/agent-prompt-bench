---
prompt_id: code-review
prompt_target: claude-code
tags:
  - agent-prompt
prompt_vars:
  repo: auth-service
  branch: release/v2
prompt_assertions:
  required_headings:
    - Context
    - Constraints
    - Output Format
  forbidden_patterns:
    - TODO
    - FIXME
  max_tokens: 400
  required_json_keys:
    - verdict
    - summary
prompt_matrix:
  repo: [auth-service, billing-api]
  focus: [security, performance]
---
# Code review for {{repo}}

## Context
Review the changes on branch `{{branch}}` in `{{repo}}` with primary focus on {{focus:security}}.

## Constraints
- Keep feedback concise and actionable.
- Verify no credentials or tokens are leaked.
- Preserve existing line endings and formatting.

## Output Format
Return a JSON object matching this shape:

```json
{
  "verdict": "pass",
  "summary": "Short release-readiness summary"
}
```
