import SwiftUI

// MARK: - Adaptive Luminous Backdrop for Optical Glass Refraction

struct LiquidAmbientBackdrop: View {
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        ZStack {
            Color(.systemGroupedBackground)

            GeometryReader { geo in
                let w = geo.size.width
                let h = geo.size.height

                Circle()
                    .fill(
                        RadialGradient(
                            colors: [
                                Color.cyan.opacity(colorScheme == .dark ? 0.16 : 0.14),
                                Color.clear
                            ],
                            center: .center,
                            startRadius: 10,
                            endRadius: w * 0.68
                        )
                    )
                    .frame(width: w * 1.1, height: w * 1.1)
                    .offset(x: -w * 0.28, y: -h * 0.12)

                Circle()
                    .fill(
                        RadialGradient(
                            colors: [
                                Color.blue.opacity(colorScheme == .dark ? 0.15 : 0.11),
                                Color.indigo.opacity(colorScheme == .dark ? 0.08 : 0.06),
                                Color.clear
                            ],
                            center: .center,
                            startRadius: 10,
                            endRadius: w * 0.72
                        )
                    )
                    .frame(width: w * 1.15, height: w * 1.15)
                    .offset(x: w * 0.26, y: h * 0.34)
            }
            .allowsHitTesting(false)
        }
        .ignoresSafeArea()
    }
}

// MARK: - Liquid Glass Morphing Container (iOS 26+ GlassEffectContainer with Fallback)

struct TelosGlassCluster<Content: View>: View {
    var spacing: CGFloat = 10
    @ViewBuilder var content: () -> Content

    var body: some View {
        if #available(iOS 26.0, *) {
            GlassEffectContainer(spacing: spacing) {
                content()
            }
        } else {
            content()
        }
    }
}

// MARK: - Liquid Glass View Modifiers (iOS 26+ .glassEffect with Material Fallback)

private struct TelosGlassCapsuleModifier: ViewModifier {
    var tint: Color?
    var interactive: Bool

    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content
                .glassEffect(
                    Glass.regular.tint(tint).interactive(interactive),
                    in: Capsule()
                )
        } else {
            content
                .background {
                    ZStack {
                        Capsule().fill(.regularMaterial)
                        if let tint {
                            Capsule().fill(tint.opacity(0.18))
                        }
                    }
                }
                .overlay(
                    Capsule()
                        .strokeBorder(Color.white.opacity(0.28), lineWidth: 0.7)
                )
        }
    }
}

private struct TelosGlassCardModifier: ViewModifier {
    var cornerRadius: CGFloat
    var tint: Color?
    var interactive: Bool

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        if #available(iOS 26.0, *) {
            content
                .glassEffect(
                    Glass.regular.tint(tint).interactive(interactive),
                    in: shape
                )
        } else {
            content
                .background {
                    ZStack {
                        shape.fill(.regularMaterial)
                        if let tint {
                            shape.fill(tint.opacity(0.16))
                        }
                    }
                }
                .overlay(
                    shape.strokeBorder(Color.white.opacity(0.25), lineWidth: 0.7)
                )
        }
    }
}

extension View {
    func telosGlassCapsule(tint: Color? = nil, interactive: Bool = false) -> some View {
        modifier(TelosGlassCapsuleModifier(tint: tint, interactive: interactive))
    }

    func telosGlassCard(cornerRadius: CGFloat = 20, tint: Color? = nil, interactive: Bool = false) -> some View {
        modifier(TelosGlassCardModifier(cornerRadius: cornerRadius, tint: tint, interactive: interactive))
    }

    @ViewBuilder
    func telosGlassButtonStyle(prominent: Bool = false) -> some View {
        if #available(iOS 26.0, *) {
            if prominent {
                self.buttonStyle(.glassProminent)
            } else {
                self.buttonStyle(.glass)
            }
        } else {
            if prominent {
                self.buttonStyle(.borderedProminent)
            } else {
                self.buttonStyle(.bordered)
            }
        }
    }
}
