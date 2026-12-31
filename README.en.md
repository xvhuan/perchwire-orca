# Perchwire for Orca

[中文](README.md) · Follow your GitHub pull requests and issues in separate Orca Bot chats. Reviews, comments, failed checks and status changes return to the same chat.

![Perchwire in the Orca sidebar with sample data](assets/orca.png)

1. Install Orca 1.4.328 or newer and [GitHub CLI](https://cli.github.com/) on the same computer. Sign in to github.com with `gh auth login`.
2. Run `orca plugin install xvhuan/perchwire-orca@v0.1.0` (Linux: `orca-ide`). Review the permissions and follow Orca’s confirmation prompt.
3. Create or enable an Orca Bot. Open any local folder in Orca, even an empty one. In the Perchwire sidebar, choose the Bot and enter the folder’s absolute path. Select **Save and listen**.

The first scan establishes a baseline. Later scans run every two minutes. Open the panel after restarting Orca. Use **Check now** to scan immediately, **Pause** to stop new handoffs and **Refresh** to reload account and Bot choices. Do not run a separate Perchwire listener for the same destination.

The trusted worker runs with your local user permissions. It uses the GitHub and Orca CLIs to follow your open items in public repositories. It sends metadata, not titles or comment bodies. Bot usage can incur model charges. The plugin makes no GitHub writes. Local plugin storage holds settings and the last 30 deliveries. A SQLite database in `.perchwire-orca` under the Orca profile (or home directory) tracks deduplication and chats. If a receipt is uncertain, check the Bot chat and `orca plugin logs xvhuan.perchwire` before retrying.

[MIT](LICENSE) · [Brand terms](BRAND.md)
