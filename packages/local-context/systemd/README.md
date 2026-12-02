# packages/local-context/systemd/

| File | What it is |
| --- | --- |
| `local-context.service` | systemd user unit: restart-on-failure, start-on-login, XDG dirs, mkdir before start, NoNewPrivileges, PrivateTmp, MemoryMax, CPUQuota; socket in `$XDG_RUNTIME_DIR`. |

Copy to `~/.config/systemd/user/`, `systemctl --user daemon-reload`, `systemctl --user enable --now local-context.service`.
