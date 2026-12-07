# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# The app's own native modules are found by React Native by name.
-keep class com.masselabs.zkproofport.** { *; }

# Nitro modules (react-native-quick-crypto and others) and VisionCamera reach
# their Kotlin classes from C++ through JNI by name, which R8 cannot see.
-keep class com.margelo.** { *; }
-keep class com.mrousavy.camera.** { *; }

# Credential Manager loads its Play services provider by reflection
# (passkeys and the on-device Google ID token).
-if class androidx.credentials.CredentialManager
-keep class androidx.credentials.playservices.** { *; }

# The wallet connection library's payment module is Rust behind UniFFI over
# JNA, which binds Kotlin classes and fields to native code by name and
# reflection. It ships no keep rules of its own.
-dontwarn java.awt.**
-keep class com.sun.jna.** { *; }
-keepclassmembers class * extends com.sun.jna.** { *; }
-keep class uniffi.** { *; }
-keep class com.yttrium.** { *; }
-keep class com.walletconnect.reactnativemodule.** { *; }

