# 历史证据建议 API

## 定位

`POST /api/v1/recommendations/historical` 是只读、确定性、可解释的本机建议接口。使用 `POST` 是为了避免仓库绝对路径进入 URL/query 日志；接口不会写数据库、修改任务或调用 Agent。

输入：

```json
{
  "projectPath": "D:/WorkSpace/github/example",
  "windowDays": 180,
  "riskContext": {
    "expectedPaths": ["src/**", "tests/**"],
    "expectedChangedFiles": 12,
    "expectedChangedBytes": 262144
  }
}
```

输出只包含仓库和命令的 SHA-256 指纹、样本数、时间窗、数值特征、理由及置信度，不返回仓库路径、风险路径模式、验证命令文本或验证输出。响应设置 `Cache-Control: no-store`。

## 样本门槛与算法

- 算法版本：`historical-advisory-v1`。
- 只聚合同一规范化源仓库、时间窗内、没有活跃 run/invocation，且任务状态为 `awaiting_acceptance`、`completed`、`failed` 或 `cancelled` 的终态执行任务。
- 样本必须具备任务资源预算、全部可归入 completed/failed/cancelled 的终态 execute run，以及可通过 `input_sha256` 复算的本机风险决策；中间态、run 计数不一致、损坏或超出 JavaScript 安全整数范围的数据会被排除。
- 最少需要 10 个合格样本，最多读取最近 500 个。任一建议所需的细分样本不足时，该项明确返回 `status: "unavailable"`。
- 风险建议基于不利终态率、历史风险分布和预计变更规模分位数；它不计算或授予无人值守资格。
- 预算建议只使用成功终态样本的 P90，加 25% 余量，并受当前本机硬上限约束。没有正费用记录时费用维度单独标记不可用，避免把未配置定价误判为零成本。
- Verification 建议只使用当前 Profile SHA-256 匹配的 baseline 样本，动作仅可能是保持、人工增强/诊断或定义 required 覆盖；不会移除 required 命令。

## 强制边界

建议结果永远不会：

- 修改风险策略、任务预算或 Verification Profile；
- 开启 `autoExecute`、创建授权或改变任务状态；
- 绕过路径策略、required verification、reviewer 或最终人工验收；
- 将项目路径、命令、输出或历史内容发送到本机之外。

调用方如希望采用某项建议，必须通过既有独立配置/任务 API 显式操作，并重新经过当前版本化风险策略和 admission 检查。

## 统计局限与后续校准

当前置信度仅按合格样本量分档，不是经生产数据校准的成功概率。单仓库离线历史可能存在任务选择偏差、模型/Provider 漂移、Profile 漂移、失败标签不完整和时间相关性；因此不能用它宣称推荐准确率或自动化收益。

产品验收前仍需使用明确授权的真实任务，按仓库、任务类型、Provider/模型和 Profile 版本分层建立训练外评估集，并至少量化：

- 风险建议的误报率、漏报率及高风险召回率；
- 预算 P90 + 余量的超限率和过度预留率；
- Verification 建议对新增失败检出率、环境阻塞误判和执行时长的影响；
- 时间漂移下的校准误差，以及模型、策略或 Profile 升级后的失效窗口。

在真实样本达到门槛并完成外部校准前，该能力只能作为本机 advisory 使用。

任务控制台的“历史证据建议”面板只展示上述报告，不提供应用入口；切换源仓库时会立即清除上一仓库的结果，且仅在响应声明全部只读 guardrail 时展示。
