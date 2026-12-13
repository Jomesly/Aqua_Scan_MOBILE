# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# ---------------------------------------------------------------------------
# Aqua Scan release keep rules. Capacitor and its plugins ship consumer rules;
# these are explicit belt-and-braces keeps for everything reached by
# reflection (the Capacitor bridge) or from native code (JNI).
# ---------------------------------------------------------------------------
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions

# App: MainActivity and the AquaVisionPlugin (OpenCV + ONNX on-device vision)
-keep class com.aquascan.mobile.** { *; }

# Capacitor bridge and plugins (methods are looked up by name via @PluginMethod)
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * { @com.getcapacitor.PluginMethod public <methods>; }
-keep class com.capacitorjs.plugins.** { *; }   # @capacitor/app, camera, filesystem, share

# @capacitor-community/sqlite and its SQLCipher JNI layer
-keep class com.getcapacitor.community.database.sqlite.** { *; }
-keep class net.zetetic.** { *; }
-dontwarn net.zetetic.**

# @capgo/capacitor-updater (self-hosted manual OTA)
-keep class ee.forgr.capacitor_updater.** { *; }

# OpenCV and ONNX Runtime: Java classes are called back from native code
-keep class org.opencv.** { *; }
-keep class ai.onnxruntime.** { *; }
-dontwarn org.opencv.**
-dontwarn ai.onnxruntime.**

# Any class with native methods keeps its JNI method names
-keepclasseswithmembernames,includedescriptorclasses class * { native <methods>; }
