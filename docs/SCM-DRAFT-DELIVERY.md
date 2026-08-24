# GitHub / GitLab 草稿交付边界

## 当前结论

本仓库已实现 provider-neutral 的 **Draft PR/MR 交付底座**，但尚未注册真实
GitHub/GitLab 外部写 adapter。因此当前能力是：本地预览、持久化 `prepared` 请求、
生成可复算证据、创建短期显式授权；不是“已经发布 PR/MR”。

生产代码中不存在可调用外部 adapter 的执行函数。外部发布边界是固定拒绝的 kill switch；
即使调用方传入带回调的伪 adapter，系统也只返回 `501`，不会检查或执行该回调。仅有一条
未来接入真实 adapter 的合规路径：先完成下述数据库原子 claim、outbox 与恢复协议，再以新
接口替换 kill switch，不能恢复“调用方自行保证原子”的内存参数调用方式。

`GET /api/v1/deliveries/capabilities` 是当前能力的权威声明。只要
`operations.publish=false` 或 `registeredExternalAdapters=[]`，UI 和调用方都不得显示为
“已集成”或“已发布”。

## 不变量

1. 交付模式在数据库和 TypeScript 合约中都只有 `draft`。
2. preview 和 prepare 不产生任何 GitHub/GitLab 写入，也不隐式创建外部写授权；prepare
   必须提交同一输入刚生成的 `previewEvidenceSha256`，不能跳过预览阶段。
3. 外部写授权与方案/执行授权分离，必须由本地用户提供理由、风险确认和 1 分钟至
   24 小时的过期时间。
4. 授权只覆盖 `push_branch` 与 `create_draft_change_request`；不覆盖 commit、force push、
   merge、rollback 或删除分支。
5. prepare 和 authorize 都绑定 Verification Profile、workspace snapshot、完整 HEAD、
   `ai-task/{taskId}` 分支、执行版本、任务更新时间、最终方案和 reviewer 证据；任一漂移都会
   fail-closed。写入事务会锁定任务与当前 Verification Profile 后再次核对证据。
6. 任务必须处于 `awaiting_acceptance` 或 `completed`，且当前门禁仍然有效。
7. 真正可发布还要求任务分支干净、HEAD 是 `baseCommit` 的后续提交。系统不会为了交付
   自动 commit。

## API

| API                                                   | 本地持久化 | 外部写 | 说明                                           |
| ----------------------------------------------------- | ---------: | -----: | ---------------------------------------------- |
| `POST /api/v1/deliveries/tasks/:taskId/preview`       |         否 |     否 | 重新取证并生成草稿预览                         |
| `POST /api/v1/deliveries/tasks/:taskId/requests`      |         是 |     否 | 验证预览哈希后持久化 `prepared` 请求和证据哈希 |
| `GET /api/v1/deliveries/tasks/:taskId/requests`       |         否 |     否 | 查询任务交付历史                               |
| `POST /api/v1/deliveries/requests/:id/authorizations` |         是 |     否 | 重验后创建短期显式授权                         |
| `POST /api/v1/deliveries/requests/:id/publish`        |         否 |     否 | 当前固定返回 `501`，明确未安装 adapter         |

请求目标只接受 `{ provider, repository, baseBranch }`。`repository` 必须是无凭据的
`namespace/name` 路径，不能传 URL、Token 或用户名密码。

任务控制台的“草稿交付准备”面板是这三阶段的最小 UI。它展示 capability、阻断原因、
证据摘要、准备历史与本地授权状态，但没有任何真实外部写入入口；授权成功文案也只表示
本地记录已创建。

## 推荐操作顺序

```text
AI 收敛并生成可信快照
  -> 人工显式 commit
  -> 再次执行 Verification Profile 与 B/C reviewer
  -> preview
  -> prepared request
  -> 人工提供理由、风险确认和过期时间
  -> explicit authorization
  -> （未来）一次性消费授权并创建 Draft PR/MR
  -> 人工在 SCM 审查/合并
```

commit 会改变 HEAD，从而改变 workspace snapshot。若在验证/审查之后才 commit，旧证据
不会自动继承；必须重新跑控制面门禁。这是有意的 fail-closed 行为。

## 真实 adapter 上线前仍需完成

1. 使用系统 Secret Manager，而不是数据库、请求体或子进程环境全量继承来保存 Token。
2. 为 GitHub/GitLab 分别实现最小权限 adapter；只允许精确 HEAD 的普通 push 和 Draft
   PR/MR 创建，禁止 force push、merge 与分支删除。
3. 在同一个数据库事务中用 `SELECT ... FOR UPDATE` 锁定 delivery request 和一次性授权，
   重验授权未过期、未撤销、`consumed_at IS NULL` 以及 snapshot/head/branch/Profile/证据；
   只允许原子地从 `authorized` claim 到 `publishing`，并持久化 claim/fencing token。不得把
   request、authorization 或 current snapshot 作为脱离数据库锁的内存信任输入。
4. 在 claim 事务内写入 crash-safe outbox 和稳定幂等键；worker 只能消费已提交 outbox。
   外部成功、本地落库失败时必须用 provider 资源 ID/幂等键查询并收敛，启动恢复不得重复
   push 或创建 PR/MR。
5. 完成后以事务写入 `consumed_at`、provider ID/URL、结果状态和审计事件；失败、超时、进程
   崩溃与租约过期必须有确定的 recovery 状态机，不能把 authorization 留成可并发重放。
6. 校验 provider 返回的资源确实为 draft，并将 provider ID/URL 与 evidence hash 绑定。
7. 在专用 GitHub/GitLab 沙箱仓库完成：Token 权限、网络失败、限流、重复请求、进程崩溃、
   分支竞争、授权过期、返回非 draft 等故障注入测试。

完成上述真实沙箱验收前，不得宣称 GitHub/GitLab 草稿交付“产品验收完成”。
