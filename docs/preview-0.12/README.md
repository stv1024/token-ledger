# TokenLedger 0.12 · 使用指南

[中文](#中文) · [English](#english) · [Technical notes](../history-study/implementation.md)

## 中文

**0.12.0** 使用合成数据举例。升级前先看[升级与回退](#升级与回退)。Paseo 应用和 daemon 均需 0.16.0 或更新版本。

### 找到会话

1. 点侧栏底部的 **TokenLedger** 查看 **Today**。从命令中心选择 **Open TokenLedger Overview** 时默认 **All time**。**7 days** 和 **30 days** 都含今天，按客户端本地午夜和轮次结束时间筛选。
2. **Sessions** 跨 Workspace 列出会话。限时范围显示有记录或正在运行的会话。**All time** 还可能列出目录中暂无记录的会话。Workspace 来自当前目录，可能只显示短 ID 或缺失。
3. 输入会话标题、完整 Agent ID、Workspace、模型或 provider，按 **Cost / Tokens / Recent / Turns** 排序。搜索只过滤列表，顶部汇总仍覆盖这台主机在所选范围内的全部会话。此页没有 Workspace 小计、趋势图或独立排行榜。
4. 点会话进入该 agent 的账本，沿用总览范围。可在详情单独切换范围。点 **All sessions** 返回原列表。点 **Copy ID** 复制完整 ID。点列表箭头或 **Open agent** 跳转。仅 Agent 归档时可查看对话而不恢复，整个工作区归档时可能只能进入归档页。**Untitled** 表示无标题，**Unavailable** 表示目录暂不可查，不能据此判定已删除。从 agent 面板或输入框旁的徽标打开账本时，默认 **All time**。

![合成总览中展开的 Data coverage，显示全账本与所选范围](coverage.jpg)

展开 **Data coverage**。上图全账本有 35 条有效记录。7 天内有 29 轮，另有 1 条快照未计入。29 轮中，8 轮有运行器报告费用，16 轮使用估价，5 轮费用未知。因此 ≈$9.37 仅为已知费用合计。

- **Ledger / Session · all dates** 分别覆盖全账本或当前会话的所有日期。起止日期只代表观测到的最早和最晚记录。**Earlier history unknown** 表示导入前的完整性未知。无有效日期的记录只进入 **All time**。无效行和重复 ID 按全账本统计。无效行跳过，已有的有效重复行分别计数。
- **Selected range** 只汇总可归属到轮次的用量。会话、分支或归属不明的快照可见，但不计入轮次合计和逐轮估价。缺报或离线缺口可能导致少计。
- **≥** 表示已知 token 下限。**Unknown** 表示未知，零表示已知为零。缓存写入缺失时，命中率可能只能给出上限 **≤**。无可用分母或上限达到 99.5% 时显示 **?**。
- **≈** 表示含估价。会话行的星号可表示部分估价或有未定价轮次，单轮星号表示部分估价。展开轮次查看费用来源。默认优先使用运行器报告值。只有启用自定义价格覆盖后，匹配的本地价格才会替换显示值。实际扣款以账单为准。

### 查看更早记录

**Saved records** 按保存顺序倒序显示，每次最多加载 10 条。点 **Load earlier records** 继续。分页时，记录和汇总固定在同一份已落盘快照上。汇总覆盖全部匹配记录。轮次编号沿用筛选前的会话序号。

![合成 Notebook 会话已加载 20 条，范围峰值为 40,000 token](range-peak.jpg)

上图已加载 20 / 248 条。**Range peak** 是该会话所选范围内单轮已知 token 总数的最大值。即使峰值所在行还没加载，10,000 也占 40,000 的四分之一。翻页不会改变刻度。仅当历史接口省略峰值字段时，**Loaded peak** 才按已加载记录计算，继续加载可能改变刻度。快照不参与峰值计算。

实时用量继续更新。总览可计入范围内已结束但待写入的轮次，保存历史排除它们。待写入数跨所有日期。出现 **Ledger write failed** 时，先检查磁盘空间和目录写入权限，保留检查点。**New records · Refresh** 表示该会话有新增落盘记录，可能在当前日期范围外。点 **Refresh** 从第一页重新读取。切换范围、重新定价或分页游标失效也可能重新开始。

### 升级与回退

1. **每次切换版本前**，暂停新任务，等进行中的轮次结束、待写入清空，停止插件写入。确认 `tracker-state.json` 中没有未结束轮次或待写入记录。将 daemon 上整个 `PASEO_HOME/plugins/token-ledger/`（默认 `~/.paseo/plugins/token-ledger/`）备份到插件目录之外。包括新旧账本、清单、价格、当前和退役状态文件。只允许一个写入者。
2. **首次启动**会复制现有 `ledger.jsonl`，扫描并校验后启用 `history-v1/manifest.json` 和 `history-v1/turns.jsonl`。没有旧文件时从空账本开始。保留原文件原位不动。后续只在新账本追加轮次，不按条数自动裁剪。为副本和增长预留空间。重新打开客户端，检查插件运行状态和 **Data coverage**。
3. **0.11.2** 在追加后超过 2,200 条时保留最近 2,000 条。0.12 版无法恢复已裁剪或从未记录的历史。回退后旧版只读写旧账本，仍共用状态文件，看不到迁移后新增的历史。不要把长账本复制回旧路径。
4. **再次升级**时，旧文件原样保留且新账本配对完整，可继续使用。若回退期间完全没有新活动，也可整体恢复回退前备份。若旧版新建、改写或裁剪了旧账本，或原文件被移除，0.12 版检测到差异会停止加载。立即停写，分别保留两套历史、状态文件及备份。离线核对重叠记录、待写入项和会话费用基线后再恢复。没有自动合并功能。切勿直接拼接、删除清单或用旧备份覆盖新活动。

## English

Use **Copy ID** in a session detail. The row arrow opens the Agent without restoring it. When the entire workspace is archived, Paseo may show the archive page instead. **Untitled** means no title. **Unavailable** means the directory could not resolve the Agent.

**Version 0.12.0.** The examples below use synthetic data. Read [Upgrade and rollback](#upgrade-and-rollback) before updating. Both the Paseo app and daemon require 0.16.0 or later.

### Find a session

1. Open **TokenLedger** in the sidebar footer for **Today**, or choose **Open TokenLedger Overview** in the command center for **All time**. **7 days** and **30 days** include today. The filter uses the turn end time and local midnight on the viewing device.
2. **Sessions** lists agents across workspaces. A dated range includes sessions with records in that range and active sessions. **All time** can also include catalog entries without records. Workspace labels come from the current catalog and may be abbreviated IDs or absent.
3. Search by title, full Agent ID, workspace, model or provider. Sort by **Cost / Tokens / Recent / Turns**. Search affects only the list. The totals cover all sessions on this host in the selected range. This view has no workspace subtotals, trend charts or separate rankings.
4. Select a row to inspect that agent’s ledger. It starts with the overview range. Change it independently and use **All sessions** to return to the original list. **Open agent** takes you to the conversation when available. The agent panel and composer pill open the ledger on **All time**.

In the [overview example](coverage.jpg), expand **Data coverage**. The ledger has 35 valid records across all dates. The seven-day range has 29 turns and one excluded snapshot. Eight turns have reported costs, 16 have estimates and five have unknown costs. The ≈$9.37 total covers only known costs.

- **Ledger / Session · all dates** covers the whole ledger or the selected agent. Dates mark the earliest and latest observations. **Earlier history unknown** means the imported file may be incomplete. Undated records appear only in **All time**. Invalid lines and repeated IDs are ledger-wide counts. Invalid lines are skipped. Existing valid duplicate rows count separately.
- **Selected range** sums attributable usage. Session, branch and unknown-scope snapshots remain visible and contribute neither turn totals nor turn estimates. Gaps and missing reports can cause undercounts.
- **≥** marks a lower bound on known tokens. **Unknown** means unavailable. Zero is a measured value. Missing cache writes may leave only an upper bound **≤** on hit rate. **?** indicates an unavailable denominator or a bound of at least 99.5%.
- **≈** includes estimates. An asterisk on a session indicates partial estimates or unpriced turns. On a turn it indicates a partial estimate. Expand the turn to check the source. Runtime reports take priority by default. Only a matching local price with the override enabled can supersede a report. Check the provider invoice for actual charges.

### Read earlier records

**Saved records** shows the newest saves first. Choose **Load earlier records** for up to ten more. Pages and totals share one frozen snapshot of committed records. Totals cover all matches. Turn numbers retain their positions before filtering.

In the [session example](range-peak.jpg), 20 of 248 records have loaded. **Range peak** is the largest known token sum for a single turn in the selected session and range. A 10,000-token turn fills one quarter of the track even before the 40,000-token turn loads. Paging keeps that scale. Only a history response that omits the peak field uses **Loaded peak**, which can grow as more rows load. Snapshots do not set the scale.

Live usage continues to update. Overview totals can include pending closed turns in range. Saved history excludes them. Pending counts cover all dates. If **Ledger write failed** appears, check free space and write permissions and preserve the checkpoint. **New records · Refresh** signals a new committed record for this agent, possibly outside the range. **Refresh** starts again on page one. Changing the range, repricing or an expired cursor can also restart paging.

### Upgrade and rollback

1. **Before each version switch**, pause new work, let turns and writes finish, then stop plugin writes. Check that `tracker-state.json` has no open turns or pending records. Back up the entire daemon directory `PASEO_HOME/plugins/token-ledger/` (default `~/.paseo/plugins/token-ledger/`) outside the plugin folder. Include both ledgers, the manifest, pricing, live and retired journals. Allow only one writer.
2. **First start** copies the existing `ledger.jsonl`, scans and verifies the copy, then activates `history-v1/manifest.json` and `history-v1/turns.jsonl`. Without a legacy file it starts empty. Leave the original untouched in place. New turns go to the new ledger without automatic count trimming. Reserve space for the copy and growth. Reopen the client and check plugin status and **Data coverage**.
3. **0.11.2** keeps the newest 2,000 records when an append pushes the count above 2,200. Migration cannot recover trimmed or never-recorded history. After downgrade the old version uses the legacy ledger and shared journals. It cannot display later additions to the new ledger. Never copy the long ledger onto the legacy path.
4. **Returning to 0.12** works with unchanged legacy bytes and the intact history pair. If there was no new activity, you can also restore the entire pre-downgrade backup. If the old version created, changed or trimmed the legacy file, or the original disappeared, loading stops on mismatch. Stop writes and preserve both histories, journals and backups separately. Reconcile overlapping records, pending writes and session cost baselines offline before resuming. There is no automatic merge. Never concatenate files, delete the manifest or overwrite new activity with a backup.

Built by Stephen Zhou · [Follow on X](https://x.com/stv1024) · [More Paseo plugins](https://paseo.sh/plugins/stv1024)
