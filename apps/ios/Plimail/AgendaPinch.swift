import SwiftUI
import UIKit

/// The pinch that moves the agenda between Jour, 3 jours, Mois and Année, as a UIKit recognizer.
///
/// A SwiftUI `MagnifyGesture` on the content lost most pinches: the first finger down starts the scroll view's pan,
/// which then owns the touches, and the magnify gesture is cancelled without its `onEnded`, so the flag that allowed
/// one step per gesture stayed set and blocked the pinches after it too. A `UIPinchGestureRecognizer` on the
/// screen's root view sees the touches whatever view is under them, recognizes alongside the scroll views, and
/// always ends (ended, cancelled or failed), so each gesture starts afresh.
///
/// The catcher is drawn behind the content and gives the area the pinch counts in; the recognizer itself sits on the
/// root view of the controller that shows it, so it is above the scroll views and not on the sheets.
struct AgendaPinchCatcher: UIViewRepresentable {
    /// False while another tab is on screen: its content is kept alive behind.
    var enabled: Bool
    /// The fingers moved: the scale since they came down, and where they are, in the catcher's unit square.
    var changed: (CGFloat, UnitPoint) -> Void
    /// Once a gesture, when the scale passes a threshold: true for out (fingers closing). The point is in the catcher.
    var stepped: (Bool, CGPoint, UnitPoint) -> Void
    /// The fingers lifted, or the gesture was cancelled.
    var ended: () -> Void

    /// Closing the fingers to 80 % of where they started, or opening them to 125 %, takes one step.
    static let outThreshold: CGFloat = 0.8
    static let inThreshold: CGFloat = 1.25

    func makeUIView(context: Context) -> CatcherView {
        let view = CatcherView()
        view.coordinator = context.coordinator
        return view
    }

    func updateUIView(_ view: CatcherView, context: Context) {
        context.coordinator.parent = self
    }

    static func dismantleUIView(_ view: CatcherView, coordinator: Coordinator) {
        coordinator.detach()
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class CatcherView: UIView {
        weak var coordinator: Coordinator?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            coordinator?.attach(to: self)
        }

        // The touches go to the content above it.
        override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { nil }
    }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: AgendaPinchCatcher
        private weak var catcher: UIView?
        private var hasStepped = false
        private lazy var recognizer: UIPinchGestureRecognizer = {
            let recognizer = UIPinchGestureRecognizer(target: self, action: #selector(pinch(_:)))
            recognizer.delegate = self
            return recognizer
        }()

        init(parent: AgendaPinchCatcher) {
            self.parent = parent
        }

        func attach(to view: UIView) {
            catcher = view
            detach()
            guard view.window != nil else { return }
            Self.host(of: view).addGestureRecognizer(recognizer)
        }

        func detach() {
            recognizer.view?.removeGestureRecognizer(recognizer)
        }

        /// The root view of the controller that shows `view`: the content's scroll views are inside it, the sheets
        /// presented over it are not.
        private static func host(of view: UIView) -> UIView {
            var current = view
            while !(current.next is UIViewController), let superview = current.superview {
                current = superview
            }
            return current
        }

        @objc private func pinch(_ recognizer: UIPinchGestureRecognizer) {
            guard let catcher else { return }
            let point = recognizer.location(in: catcher)
            let size = catcher.bounds.size
            let unit = UnitPoint(x: point.x / max(size.width, 1), y: point.y / max(size.height, 1))
            switch recognizer.state {
            case .began:
                hasStepped = false
                stopScrolling(under: recognizer)
                parent.changed(recognizer.scale, unit)
            case .changed:
                guard !hasStepped else { return }
                if recognizer.scale < AgendaPinchCatcher.outThreshold {
                    hasStepped = true
                    parent.stepped(true, point, unit)
                } else if recognizer.scale > AgendaPinchCatcher.inThreshold {
                    hasStepped = true
                    parent.stepped(false, point, unit)
                } else {
                    parent.changed(recognizer.scale, unit)
                }
            default:
                if !hasStepped { parent.ended() }
                hasStepped = false
            }
        }

        /// A pinch is not a scroll: the scroll view the fingers are on lets go of them (its pan is cancelled), so the
        /// month or the hours under the fingers do not slide while they pinch.
        private func stopScrolling(under recognizer: UIGestureRecognizer) {
            guard let host = recognizer.view else { return }
            var view = host.hitTest(recognizer.location(in: host), with: nil)
            while let current = view, current !== host {
                if let scroll = current as? UIScrollView, scroll.panGestureRecognizer.state != .possible {
                    scroll.panGestureRecognizer.isEnabled = false
                    scroll.panGestureRecognizer.isEnabled = true
                }
                view = current.superview
            }
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard parent.enabled, let catcher, catcher.window != nil, !catcher.isHidden else { return false }
            return catcher.bounds.contains(gestureRecognizer.location(in: catcher))
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            true
        }
    }
}

/// Where the rows of the month view and the small months of the year view are on screen, in the content's
/// coordinates, so a pinch or a tap zooms on the day or the month under the finger. A plain reference: the views
/// write to it while they lay out, and nothing is drawn from it.
final class AgendaZoomTargets {
    static let space = "agendaContent"

    /// The week rows of the month view, by their Monday.
    var weeks: [Date: CGRect] = [:]
    /// The small months of the year view, by their first day.
    var months: [Date: CGRect] = [:]
    /// The size of the content area.
    var size: CGSize = .zero

    func week(at point: CGPoint) -> (monday: Date, frame: CGRect)? {
        weeks.first { $0.value.contains(point) }.map { ($0.key, $0.value) }
    }

    func month(at point: CGPoint) -> Date? {
        months.first { $0.value.contains(point) }?.key
    }

    /// `point` in the content's unit square, for the anchor of a scale.
    func unit(_ point: CGPoint) -> UnitPoint {
        UnitPoint(x: point.x / max(size.width, 1), y: point.y / max(size.height, 1))
    }
}

extension View {
    /// Keeps this view's frame in `targets` for as long as it is laid out.
    func zoomTarget(_ targets: AgendaZoomTargets, _ keyPath: ReferenceWritableKeyPath<AgendaZoomTargets, [Date: CGRect]>, _ key: Date) -> some View {
        onGeometryChange(for: CGRect.self) { $0.frame(in: .named(AgendaZoomTargets.space)) } action: { frame in
            targets[keyPath: keyPath][key] = frame
        }
        .onDisappear { targets[keyPath: keyPath][key] = nil }
    }
}

/// The small give of the content while the fingers pinch, before the step: it follows them, a little.
@MainActor @Observable
final class AgendaPinchFeedback {
    var scale: CGFloat = 1
    var anchor: UnitPoint = .center
}

struct AgendaPinchFeedbackEffect: ViewModifier {
    let feedback: AgendaPinchFeedback

    func body(content: Content) -> some View {
        content.scaleEffect(feedback.scale, anchor: feedback.anchor)
    }
}
