# MultiLookup PCF 控件 (21V 兼容版)

一个专门为 Dynamics 365 / Power Apps 开发的多选查找控件。支持 **N:N (多对多)**、**1:N (一对多)** 以及 **纯字段存储** 三种模式。

特别优化了中国区 **21Vianet (世纪互联)** 环境的兼容性。

## ✨ 核心功能
- **三种关系模式**：支持关联记录到 N:N 关系，或更新 1:N 查找字段，也可以只把 ID 存入文本框。
- **21V 全兼容**：自动识别 `.cn` 环境 URL，解决 OData 关联时常见的权限和路径问题。
- **异步全选/取消**：高性能批量关联逻辑，支持并行 API 请求，不卡顿。
- **点击跳转**：已选择的标签点击直接跳转到对应记录的详情页。
- **实时搜索**：带防抖功能的 OData 搜索，支持多字段显示（主标题+副标题）。

## 🚀 快速开始

### 开发环境
1. 安装 [Node.js](https://nodejs.org/)。
2. 安装 [.NET SDK](https://dotnet.microsoft.com/download)。
3. 安装 PAC CLI: `dotnet tool install --global Microsoft.PowerApps.CLI.Tool`。

### 常用命令
```bash
# 安装依赖
npm install

# 本地调试 (Harness 预览)
npm run start

# 打包发布到环境 (需先配置 pac auth)
pac pcf push --publisher-prefix 你前缀
```

## ⚙️ 控件配置说明

| 属性 | 含义 | 示例 |
| :--- | :--- | :--- |
| **Target Entity** | 搜索哪个表 | `account` |
| **Search Field** | 搜索哪个字段 | `name` |
| **Display Fields** | 列表里想显示哪几个字段 | `name,accountnumber` |
| **Relationship Type** | 模式选择：`nn` / `1n` / `field` | `nn` |
| **Relationship Name** | 关系的架构名称 | `new_account_contact` |

## 🛠 技术细节
- 基于 PCF (Power Apps Component Framework)。
- 使用原生 JavaScript/TypeScript 实现，无笨重的第三方 UI 库，极致精简。
- 样式遵循 Fluent UI 风格，完美契合 Model-Driven Apps 原生界面。

## 📄 开源协议
MIT
