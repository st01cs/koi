# 优先验证 Tauri 桌面外壳，保留 TypeScript 执行核心

复用 React 经验和独立运行端，避免同时重写执行规则和桌面交互。首选 Tauri 2、React 与 TypeScript，接受新增 Rust 构建链的成本，Rust 限于桌面外壳和系统适配。相较全原生 GUI 优先复用跨平台管理界面，相较 Electron 优先验证轻量常驻潜力；这不是实测结论。

**状态：首选方案，尚未锁定。** 通过[原型验收](../runner-desktop/architecture.md#原型验收)再定案；若原生交互、系统集成或资源预算不达标，重新比较 SwiftUI 外壳等路线。
