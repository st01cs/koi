# 在同一仓库用 TypeScript 维护多个产品入口

为减少跨入口契约重复和跨语言修改成本，Web、服务端、CLI、MCP、Runner、SDK 与集成适配器采用 TypeScript 单仓库，接受 CLI 和 Runner 独立分发需要额外验证的代价。各应用可独立构建、测试与发布，共享公共契约不意味着共享数据库内部模型。
