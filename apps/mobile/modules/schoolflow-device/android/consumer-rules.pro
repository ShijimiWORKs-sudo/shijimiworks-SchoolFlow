# ML Kit discovers ComponentRegistrar implementations through manifest metadata
# and invokes their public zero-argument constructors through reflection.
# AGP 9 strict R8 mode no longer implicitly retains constructors for a bare
# class-only keep rule. Keep the constructor explicitly, without disabling R8.
# https://issuetracker.google.com/issues/574078150 (confirmed 2026-12-11)
-keep class * implements com.google.firebase.components.ComponentRegistrar {
    public <init>();
}
