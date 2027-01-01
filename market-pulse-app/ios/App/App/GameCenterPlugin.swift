import Capacitor
import GameKit

/// Connects the leaderboard window to Apple's Game Center: sign in, read the current lists, send scores.
/// The web side decides what counts. This only passes it on.
@objc(GameCenterPlugin)
public class GameCenterPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GameCenterPlugin"
    public let jsName = "GameCenter"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "signIn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "boards", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "submit", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "entries", returnType: CAPPluginReturnPromise)
    ]

    // Everything below is only touched on the main thread
    private var waiting: [CAPPluginCall] = []
    private var started = false
    private var settled = false
    private var current: [String: GKLeaderboard] = [:]

    /// Resolves with { signedIn, player }. Apple shows its own sign-in screen when it is needed.
    @objc func signIn(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if GKLocalPlayer.local.isAuthenticated || self.settled {
                call.resolve(self.state())
                return
            }
            self.waiting.append(call)
            guard !self.started else { return }
            self.started = true
            GKLocalPlayer.local.authenticateHandler = { [weak self] signInScreen, _ in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if let screen = signInScreen {
                        self.bridge?.viewController?.present(screen, animated: true)
                        return
                    }
                    self.settled = true
                    if !GKLocalPlayer.local.isAuthenticated { self.current = [:] }
                    let calls = self.waiting
                    self.waiting = []
                    calls.forEach { $0.resolve(self.state()) }
                }
            }
        }
    }

    private func state() -> [String: Any] {
        let player = GKLocalPlayer.local
        return ["signedIn": player.isAuthenticated, "player": player.isAuthenticated ? player.gamePlayerID : ""]
    }

    /// Resolves with the lists that are open now: { boards: [{ id, start, score?, trades? }] }.
    /// `start` is 0 for a list that never starts again. It comes from Apple, so changing the phone's clock can't start a new day, week or month.
    @objc func boards(_ call: CAPPluginCall) {
        let ids = call.getArray("ids", String.self) ?? []
        GKLeaderboard.loadLeaderboards(IDs: ids) { boards, error in
            DispatchQueue.main.async {
                if let error = error {
                    call.reject(error.localizedDescription)
                    return
                }
                let open = boards ?? []
                var out: [[String: Any]] = []
                var failure: Error?
                let group = DispatchGroup()
                for board in open {
                    group.enter()
                    board.loadEntries(for: .global, timeScope: .allTime, range: NSRange(location: 1, length: 1)) { mine, _, _, error in
                        DispatchQueue.main.async {
                            if let error = error {
                                failure = error
                            } else {
                                var row: [String: Any] = [
                                    "id": board.baseLeaderboardID,
                                    "start": (board.startDate?.timeIntervalSince1970 ?? 0) * 1000
                                ]
                                if let mine = mine {
                                    row["score"] = mine.score
                                    row["trades"] = mine.context
                                }
                                out.append(row)
                            }
                            group.leave()
                        }
                    }
                }
                group.notify(queue: .main) {
                    if let failure = failure {
                        call.reject(failure.localizedDescription)
                        return
                    }
                    self.current = Dictionary(open.map { ($0.baseLeaderboardID, $0) }, uniquingKeysWith: { first, _ in first })
                    call.resolve(["boards": out])
                }
            }
        }
    }

    /// Sends { scores: [{ id, score, trades }] }. Uses the lists from the last `boards` call, so a score
    /// for a day that has just ended is refused instead of landing in the next one.
    /// Resolves with { sent: [id] }, the lists Apple took. Rejects when it took none of them.
    @objc func submit(_ call: CAPPluginCall) {
        let scores = call.getArray("scores", JSObject.self) ?? []
        DispatchQueue.main.async {
            var failure: Error?
            var sent: [String] = []
            let group = DispatchGroup()
            for item in scores {
                guard let id = item["id"] as? String, let board = self.current[id],
                      let score = (item["score"] as? NSNumber)?.intValue,
                      let trades = (item["trades"] as? NSNumber)?.intValue else {
                    continue
                }
                group.enter()
                board.submitScore(score, context: trades, player: GKLocalPlayer.local) { error in
                    DispatchQueue.main.async {
                        if let error = error { failure = error } else { sent.append(id) }
                        group.leave()
                    }
                }
            }
            group.notify(queue: .main) {
                if sent.isEmpty && !scores.isEmpty {
                    call.reject(failure?.localizedDescription ?? "That list isn't open")
                } else {
                    call.resolve(["sent": sent])
                }
            }
        }
    }

    /// Resolves with the top of one list and the player's own place:
    /// { entries: [{ rank, name, score, me }], mine?, total }
    @objc func entries(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let count = min(max(call.getInt("count") ?? 25, 1), 100)
        GKLeaderboard.loadLeaderboards(IDs: [id]) { boards, error in
            guard let board = boards?.first, error == nil else {
                call.reject(error?.localizedDescription ?? "That list isn't open")
                return
            }
            board.loadEntries(for: .global, timeScope: .allTime, range: NSRange(location: 1, length: count)) { mine, entries, total, error in
                if let error = error {
                    call.reject(error.localizedDescription)
                    return
                }
                let me = GKLocalPlayer.local.gamePlayerID
                let row: (GKLeaderboard.Entry) -> [String: Any] = {
                    ["rank": $0.rank, "name": $0.player.displayName, "score": $0.score, "me": $0.player.gamePlayerID == me]
                }
                var out: [String: Any] = ["entries": (entries ?? []).map(row), "total": total]
                if let mine = mine {
                    var own = row(mine)
                    own["me"] = true
                    out["mine"] = own
                }
                call.resolve(out)
            }
        }
    }
}

/// The app's web view, with the add-ons that live in this project
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(GameCenterPlugin())
        bridge?.registerPluginInstance(ReviewPlugin())
        bridge?.registerPluginInstance(VoicePlugin())
    }
}
