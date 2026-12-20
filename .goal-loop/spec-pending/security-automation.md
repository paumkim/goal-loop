# Scripted security pre-flight

The OpenCode host hook now runs the plugin-owned secret scanner against the session's active repository before tool execution. The scanner accepts `--root` and is shipped with the plugin; repo-defined package scripts are never executed by the hook. A successful scan is reused per session and root until the next prompt, and failures block the call without exposing scanner output. Existing REA and coordinator checks remain unchanged.
