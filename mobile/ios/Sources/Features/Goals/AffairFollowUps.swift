import SwiftUI

// Fold each follow-up into its existing affair. Older hosts only expose the
// source tool's call ID and timestamp, so recover its task link from the log.
struct AffairFollowUps {
    var linked: [String: [FollowUpItem]] = [:]
    var standalone: [FollowUpItem] = []

    init(items: [FollowUpItem], tasks: [TelosTask], tools: [ToolCallRecord], mainID: String?) {
        let main = tasks.filter { $0.sessionId == mainID }
        let byID = Dictionary(uniqueKeysWithValues: main.map { ($0.id, $0) })
        let linkedTools = tools.filter { $0.sessionId == mainID && $0.name == "follow_up" && $0.status == "ok" }
        for item in items {
            let target: TelosTask?
            if item.id.hasPrefix("t-") {
                target = main.first { item.id == "t-\($0.id)-\($0.revision)" }
                // A just-renamed, removed or completed task can invalidate a cached receipt.
                if target == nil { continue }
            } else if let call = linkedTools.first(where: { item.id.hasSuffix("-" + $0.callId) }),
                      case .object(let args) = call.args, case .string(let id) = args["taskId"], !id.isEmpty {
                target = byID[id]
                if target == nil { continue }
            } else {
                target = main.first { Self.key($0.title) == Self.key(item.topic) }
            }
            guard var root = target else {
                standalone.append(item)
                continue
            }
            var seen: Set<String> = []
            while let parentID = root.parentId, let parent = byID[parentID], seen.insert(root.id).inserted {
                root = parent
            }
            if !["completed", "cancelled"].contains(root.phase),
               !["completed", "cancelled"].contains(target?.phase ?? "") {
                linked[root.id, default: []].append(item)
            }
        }
    }

    private static func key(_ value: String) -> String {
        String(value.prefix(80)).lowercased().filter { !$0.isWhitespace && !"，。？！、,.?!".contains($0) }
    }
}

struct AffairFollowUpRow: View {
    let item: FollowUpItem
    let task: TelosTask?
    let mode: String
    let discuss: () -> Void
    let end: () -> Void

    private var timing: String {
        if item.asked { return "已询问，等待回复" }
        if mode == "off" || (mode == "quiet" && !item.important) { return "已暂停主动询问" }
        let date = Date(timeIntervalSince1970: item.due / 1000)
        return date > Date() ? "最早复查 " + date.formatted(date: .abbreviated, time: .shortened) : "等待合适的时机"
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Button(action: discuss) {
                HStack(alignment: .top, spacing: 12) {
                    Image(systemName: "bubble.left.and.text.bubble.right")
                        .font(.system(size: task == nil ? 18 : 14))
                        .foregroundStyle(.teal)
                        .frame(width: 21)
                    VStack(alignment: .leading, spacing: 5) {
                        if item.topic != task?.title && !item.id.hasPrefix("t-") {
                            Text(item.topic).font(.body.weight(.semibold))
                        }
                        if task == nil && !item.known.isEmpty {
                            Text(item.known).font(.subheadline).foregroundStyle(.secondary).lineLimit(4)
                        }
                        if !item.id.hasPrefix("t-") && item.missing != task?.blockerNote {
                            Text(item.missing).font(.subheadline)
                        }
                        Text(timing).font(.caption).foregroundStyle(.secondary)
                    }
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }.contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("在主聊中讨论")
            Menu {
                Button(action: discuss) { Label("讨论", systemImage: "bubble.left") }
                Button(role: .destructive, action: end) { Label("结束跟进", systemImage: "bell.slash") }
            } label: {
                Image(systemName: "ellipsis").frame(width: 28, height: 28).foregroundStyle(.secondary)
            }
            .accessibilityLabel("跟进操作")
        }
    }
}

struct FollowUpModeMenu: View {
    let mode: String
    let select: (String) -> Void
    private let choices = [
        ("off", "关闭", "暂停主动询问，保留已登记的事项。"),
        ("quiet", "安静", "只问重要事项，至少间隔三天。"),
        ("natural", "自然", "有必要时再问，每天最多一次。"),
        ("active", "积极", "每天最多两次，至少间隔六小时。")
    ]

    var body: some View {
        Menu {
            Section("主动跟进 · 09:00–20:00") {
                ForEach(choices, id: \.0) { choice in
                    Button {
                        select(choice.0)
                    } label: {
                        if choice.0 == mode {
                            Label(choice.1, systemImage: "checkmark")
                        } else {
                            Text(choice.1)
                        }
                        Text(choice.2)
                    }
                }
            }
        } label: {
            Image(systemName: "slider.horizontal.3")
        }
        .accessibilityLabel("主动跟进程度")
        .accessibilityValue(choices.first { $0.0 == mode }?.1 ?? "")
    }
}
