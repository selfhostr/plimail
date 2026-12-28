# kotlinx.serialization keeps its generated serializers through its own consumer rules.
# Retrofit interfaces of the generated client are kept by Retrofit's consumer rules.

# Retrofit reads the type of an answer from the method's signature. An answer whose body the code never looks at (`{ ok: true }`)
# is a class R8 sees no use of: it removed it and wrote `Response<Object>` in the signature, for which there is no converter, so
# the request failed before it was sent (mark as read, star, spam, sign out, a room's presence...). Every type of the wire stays;
# its name may still change. `checkReleaseApi` in build.gradle.kts fails the build if one is lost again.
-keep,allowobfuscation @kotlinx.serialization.Serializable class io.selfhostr.plimail.**
-keep,allowobfuscation class kotlinx.serialization.json.JsonObject
