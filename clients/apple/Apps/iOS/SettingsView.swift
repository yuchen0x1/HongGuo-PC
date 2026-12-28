// HongGuo iOS — 设置
// - 可同步设置（theme / 自动下一集 / 清晰度 / 通知开关）写入 LibraryStore 的 UserSettings（白名单字段），
//   设备本地设置（服务器地址）不进入同步模型。
// - 账号登录、HongGuo Sync、离线下载在本脚手架中未实现：界面如实显示“未接入/未实现”，不伪装可用。
// 状态：源码脚手架，未编译、未运行。

import SwiftUI

struct SettingsView: View {
    @EnvironmentObject private var library: LibraryStore

    @State private var serverText: String = ""
    @State private var serverMessage: String?
    @State private var serverMessageIsError: Bool = false
    @State private var keychainProbeResult: Bool?

    var body: some View {
        Form {
            serverSection
            playbackSection
            downloadSection
            notificationSection
            syncSection
            aboutSection
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas.ignoresSafeArea())
        .navigationTitle("设置")
        .onAppear {
            if serverText.isEmpty {
                serverText = AppConfig.apiBaseURL.absoluteString
            }
        }
    }

    // MARK: 服务器（设备本地）

    private var serverSection: some View {
        Section {
            VStack(alignment: .leading, spacing: Theme.spaceS) {
                TextField("http://127.0.0.1:8787", text: $serverText)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled(true)
                    .textContentType(.URL)
                    .accessibilityLabel("服务端地址")
                HStack(spacing: Theme.spaceM) {
                    Button("保存地址") {
                        if AppConfig.setApiBaseURL(serverText) {
                            serverText = AppConfig.apiBaseURL.absoluteString
                            serverMessage = "已保存，新的请求将使用该地址"
                            serverMessageIsError = false
                        } else {
                            serverMessage = "地址无效：只支持 http/https，且不能包含用户名或密码"
                            serverMessageIsError = true
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.accent)

                    Button("恢复默认") {
                        _ = AppConfig.setApiBaseURL(AppConfig.defaultBaseURLString)
                        serverText = AppConfig.apiBaseURL.absoluteString
                        serverMessage = "已恢复默认本地地址"
                        serverMessageIsError = false
                    }
                    .buttonStyle(.bordered)
                }
                if let serverMessage {
                    Text(serverMessage)
                        .font(.footnote)
                        .foregroundStyle(serverMessageIsError ? Theme.danger : Theme.success)
                }
            }
        } header: {
            Text("服务器")
        } footer: {
            Text("服务端地址属于设备本地设置，不参与同步。生产环境请使用 HTTPS；模拟器可用本机地址，真机需填写局域网/公网可访问地址。")
        }
    }

    // MARK: 播放（可同步）

    private var playbackSection: some View {
        Section {
            Toggle("自动播放下一集", isOn: Binding(
                get: { library.settings.playback.autoNext },
                set: { value in
                    _ = library.applySettingsPatch(SettingsPatch(playback: PlaybackPatch(autoNext: value)))
                }
            ))

            Picker("默认清晰度", selection: Binding(
                get: { library.settings.playback.defaultQuality },
                set: { value in
                    _ = library.applySettingsPatch(SettingsPatch(playback: PlaybackPatch(defaultQuality: value)))
                }
            )) {
                ForEach(SettingsRules.allowedQualities, id: \.self) { quality in
                    Text(qualityTitle(quality)).tag(quality)
                }
            }

            Picker("外观", selection: Binding(
                get: { library.settings.theme },
                set: { value in
                    _ = library.applySettingsPatch(SettingsPatch(theme: value))
                }
            )) {
                Text("跟随系统").tag("system")
                Text("浅色").tag("light")
                Text("深色").tag("dark")
            }
        } header: {
            Text("播放与外观（可同步字段）")
        } footer: {
            Text("以上字段属于可同步白名单；HongGuo Sync 尚未接入，当前只保存在本机。")
        }
    }

    // MARK: 下载（未实现）

    private var downloadSection: some View {
        Section {
            Picker("下载清晰度偏好", selection: Binding(
                get: { library.settings.downloads.quality },
                set: { value in
                    _ = library.applySettingsPatch(SettingsPatch(downloads: DownloadsPatch(quality: value)))
                }
            )) {
                ForEach(SettingsRules.allowedQualities, id: \.self) { quality in
                    Text(qualityTitle(quality)).tag(quality)
                }
            }
            LabeledContent("离线下载", value: "未实现")
        } header: {
            Text("下载")
        } footer: {
            Text("当前脚手架不包含离线下载：iOS 端离线 HLS/媒体下载受格式授权与系统调度限制，需单独验证后再实现；仅保存下载偏好字段。")
        }
    }

    // MARK: 通知（未实现）

    private var notificationSection: some View {
        Section {
            Toggle("更新提醒（偏好）", isOn: Binding(
                get: { library.settings.notifications.enabled },
                set: { value in
                    _ = library.applySettingsPatch(SettingsPatch(notifications: NotificationsPatch(enabled: value)))
                }
            ))
        } header: {
            Text("通知")
        } footer: {
            Text("仅保存偏好开关；系统通知权限申请与推送尚未接线，本版本不会发送任何通知。")
        }
    }

    // MARK: 同步与安全

    private var syncSection: some View {
        Section {
            LabeledContent("跨设备同步（HongGuo Sync）", value: "未接入")
            LabeledContent("官方账号登录", value: "未接入")
            Button("安全存储（Keychain）自检") {
                keychainProbeResult = KeychainStore.shared.probeAvailability()
            }
            if let keychainProbeResult {
                LabeledContent("Keychain 状态", value: keychainProbeResult ? "可用" : "不可用（不会回退到明文存储）")
                    .foregroundStyle(keychainProbeResult ? Theme.success : Theme.danger)
            }
        } header: {
            Text("同步与安全")
        } footer: {
            Text("同步令牌/账号会话只能保存在系统 Keychain（KeychainStore）；安全存储失败时不会回退到 UserDefaults 或明文文件。当前版本不包含同步与登录页面。")
        }
    }

    // MARK: 关于

    private var aboutSection: some View {
        Section {
            LabeledContent("应用版本", value: "0.1.0（源码脚手架）")
            LabeledContent("核心协议", value: "1.0（目标版本，未联调）")
            LabeledContent("同步协议", value: "1.0（未接入）")
        } header: {
            Text("关于")
        } footer: {
            Text("本客户端为源码脚手架，未编译发布、未上架，不代表已正式支持 iOS/iPadOS。实际能力与验收状态见仓库 docs/platform-support-matrix.md。")
        }
    }

    private func qualityTitle(_ quality: String) -> String {
        switch quality {
        case "auto": return "自动"
        default: return quality
        }
    }
}
