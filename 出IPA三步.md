# 三步出 .ipa（不用 Mac，全程网页操作）

> 说明：iOS 的安装包只能由 Apple 的编译器（Xcode / macOS）产出，Windows 上没有任何合法可行的替代方案。
> 这个仓库把编译工作交给 GitHub 提供的 macOS 机器（免费额度够用），你只需要点几下。
> 编译结果是**未签名 .ipa**，按你自己的证书签名安装即可（这本来就是你要求的）。

## 第 1 步：建仓库并上传

1. 打开 https://github.com/new ，Repository name 随便填（例如 `qiongmotonav`），选 **Private** 或 Public 都行，点 **Create repository**。
2. 在新仓库页面点 **uploading an existing file**（或 `Add file → Upload files`）。
3. 把本压缩包**解压后里面的全部内容**（`.github`、`app`、`ios`、`mapdata` 这几个文件夹）一起拖进去。
   - 注意：要拖文件夹本身，让仓库根目录下同时出现 `.github`、`app`、`ios`、`mapdata`。
   - 地图数据已经切成两个 14MB 的分片，就是为了避开网页上传单文件 25MB 的限制，所以拖拽上传不会失败。
4. 底下点 **Commit changes**。上传大约 1~3 分钟。

## 第 2 步：跑编译（约 5~8 分钟）

1. 仓库顶部点 **Actions** 标签页。
2. 左侧点 **build-ipa**，右侧点 **Run workflow** → 绿色按钮 **Run workflow**。
3. 等状态变成绿色对勾（期间会显示黄色转圈）。第一次可能会提示启用 workflows，点确认即可。

## 第 3 步：下载 .ipa

1. 点进这次运行记录，页面底部 **Artifacts** 区域点 **QiongMoNav-unsigned-ipa**。
2. 下载得到 `QiongMoNav-unsigned-ipa.zip`，解压里面就是 **`QiongMoNav-unsigned.ipa`** —— 这就是最终安装包。

## 签名安装（你自己来）

任选一种：
- **Sideloadly**（Windows/Mac）：拖入 ipa → 填 Apple ID → Start，自动重签并装到手机
- **爱思助手**：工具箱 → IPA 签名 → 导入 ipa → 选证书签 → 安装
- **iOS App Signer**（Mac）：ipa + 证书 + 描述文件 → 生成新 ipa → Xcode Devices 安装
- **AltStore / SideStore**：适合免费账号，7 天自动续签

> 免费 Apple ID 签的名 7 天有效，开发者账号 1 年。重签只换签名，不改包内容，地图数据在包里，离线可用。

## 常见问题

- **Archive 报 "Web folder not found"**：说明 `cp -R app/. ios/QiongMoNav/Web/` 那步没执行到，重新跑一次 workflow 即可（workflow 里已自动做）。
- **报 signing 相关错误**：Workflow 里已经强制 `CODE_SIGNING_ALLOWED=NO`，如果还报，检查是否改了 workflow。
- **想要带签名的 ipa 一步到位**：在仓库 Settings → Secrets 里加证书和描述文件，我可以把 workflow 改成自动签名版本。

## 仓库里是什么

```
.github/workflows/build-ipa.yml   GitHub 上的 macOS 编译脚本
app/                              前端（地图、离线算路、导航、语音）
ios/                              Xcode 工程（Swift，纯代码 UI + WKWebView）
mapdata/graph.bin.part1/2         海南全岛路网数据（28MB，切成两片）
```
