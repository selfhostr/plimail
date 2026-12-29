#!/usr/bin/env bash
# Generates the Kotlin client from packages/contract/openapi.json, compiles it and decodes real answers
# with it (scripts/kotlin-smoke/Smoke.kt), all in Docker: no JDK needed. CI runs it when the contract
# changes. Usage: packages/contract/scripts/kotlin-client.sh [output dir] (default: a temporary directory).
#
# The generator options are the ones the apps should use: jvm-retrofit2 with kotlinx.serialization and
# generateOneOfAnyOfWrappers, the only Kotlin library of openapi-generator that turns a union into a sealed
# type with a working decoder (jvm-okhttp4 merges the variants into one class with every key required).
set -euo pipefail

GENERATOR_IMAGE=openapitools/openapi-generator-cli:v7.28.0
JDK_IMAGE=eclipse-temurin:17-jdk
CONTRACT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${1:-$(mktemp -d)}
GRADLE_HOME=${GRADLE_USER_HOME:-$HOME/.gradle}
mkdir -p "$OUT" "$GRADLE_HOME"

docker run --rm -u "$(id -u):$(id -g)" -v "$CONTRACT":/spec:ro -v "$OUT":/out "$GENERATOR_IMAGE" generate \
  -i /spec/openapi.json -g kotlin -o /out --library jvm-retrofit2 \
  --additional-properties serializationLibrary=kotlinx_serialization,generateOneOfAnyOfWrappers=true,packageName=io.plimail.client \
  --type-mappings AnyType=JsonElement --import-mappings JsonElement=kotlinx.serialization.json.JsonElement \
  >"$OUT/generate.log"

cp "$CONTRACT/scripts/kotlin-smoke/Smoke.kt" "$OUT/src/main/kotlin/Smoke.kt"
cat >>"$OUT/build.gradle" <<'GRADLE'

task smoke(type: JavaExec) {
    classpath = sourceSets.main.runtimeClasspath
    mainClass = 'SmokeKt'
}
GRADLE

# The generated client outgrew the default heap of the Kotlin compiler (512 MB).
docker run --rm -u "$(id -u):$(id -g)" -e GRADLE_USER_HOME=/gradle -v "$GRADLE_HOME":/gradle -v "$OUT":/w -w /w \
  "$JDK_IMAGE" sh -c 'chmod +x gradlew && ./gradlew --no-daemon -q -Pkotlin.daemon.jvmargs=-Xmx3g smoke'
