// Companion Scan. The public entry of the splat flow on iOS.

#if os(iOS)

import SwiftUI
import UIKit

public struct SplatSolveConfiguration {
    public var store: SplatStore
    public var pending: PendingCapture
    public var settings: SolveSettings

    public init(store: SplatStore = SplatStore(), pending: PendingCapture = PendingCapture(), settings: SolveSettings = .forDevice()) {
        self.store = store
        self.pending = pending
        self.settings = settings
    }
}

public enum SplatSolveOutcome: Sendable, Equatable {
    /// Show this splat: one just made, or one picked from the list.
    case view(splatID: String)
    case closed
}

/// The guided capture and on-device training flow, full screen. It runs its own ARKit session, so the presenter must
/// not run another while it is open. It dismisses itself and then calls `completion`, once.
public final class SplatSolveViewController: UIViewController {
    private let configuration: SplatSolveConfiguration
    private var completion: ((SplatSolveOutcome) -> Void)?
    private var model: SplatSolveModel?
    /// The flow is dismissing itself, so its disappearance is not one from outside.
    private var leaving = false

    public init(configuration: SplatSolveConfiguration = SplatSolveConfiguration(), completion: @escaping (SplatSolveOutcome) -> Void) {
        self.configuration = configuration
        self.completion = completion
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("SplatSolveViewController is made in code")
    }

    public override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .portrait }

    public override func viewDidLoad() {
        super.viewDidLoad()
        let model = SplatSolveModel(configuration: configuration) { [weak self] outcome in
            self?.leave(with: outcome)
        }
        self.model = model
        let host = UIHostingController(rootView: SplatSolveRootView(model: model))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }

    public override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // Dismissed from outside (the presenter went away): stop, and say so.
        if isBeingDismissed && !leaving { finishOutside() }
    }

    /// Closes the flow: whatever runs is stopped, and a started solve keeps its frames for later.
    public func close(completion done: (() -> Void)? = nil) {
        model?.tearDown()
        dismissFlow { [self] in
            call(.closed)
            done?()
        }
    }

    private func leave(with outcome: SplatSolveOutcome) {
        dismissFlow { [self] in call(outcome) }
    }

    /// Dismisses from the presenter, so that a sheet or dialog over the flow goes with it. `dismiss` on the flow itself
    /// would dismiss only that, and leave the finished flow on screen: a solve can end while its stop dialog is up.
    private func dismissFlow(then done: @escaping () -> Void) {
        leaving = true
        guard let presenter = presentingViewController else { return done() }
        presenter.dismiss(animated: true, completion: done)
    }

    private func finishOutside() {
        guard completion != nil else { return }
        model?.tearDown()
        DispatchQueue.main.async { [self] in call(.closed) }
    }

    private func call(_ outcome: SplatSolveOutcome) {
        let completion = completion
        self.completion = nil
        completion?(outcome)
    }
}

#endif
