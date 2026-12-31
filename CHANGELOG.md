# CHANGELOG

## Emoji Cheatsheet
- :pencil2: doc updates
- :bug: when fixing a bug
- :rocket: when making general improvements
- :white_check_mark: when adding tests
- :arrow_up: when upgrading dependencies
- :tada: when adding new features

## Version History

### Pending Release

### v9.24.0 - 2026-12-31

- :rocket: A cached authorization of a CloudTAK video share link ends when the link expires

### v9.23.1 - 2026-12-31

- :rocket: Open RTSPS (8322) and RTMPS (1936) in the security group and task port mappings

### v9.23.0 - 2026-12-31

- :tada: With `ACM_CERTIFICATE_ARN` set, MediaMTX also serves RTSPS (8322) and RTMPS (1936). Plain RTSP and RTMP stay available

### v9.22.0 - 2026-12-30

- :arrow_up: Update MediaMTX to 1.23.0

### v9.21.0 - 2026-12-25

- :bug: A media segment of an outside HLS source was returned with every header the source sent, including its `Content-Type` - a user could point a Video Lease at a page of their own and have it served, as an active document, from the address of the Media Server. Only the headers a player needs are now passed on from an outside source, and every segment is sent with `X-Content-Type-Options: nosniff` and a sandboxing `Content-Security-Policy`
- :bug: A signed variant playlist URL was accepted on the segment route, which does not check the Lease - the playlist could still be read after the Lease expired, was deleted or had its read login changed. The segment route now makes the same Lease check for a playlist
- :bug: The management routes placed the path name in the address of the MediaMTX control API as written - a management token could reach other control API routes with an encoded `../`. A path name that is not a single path segment is now refused, in the management routes and in the path sync
- :bug: `POST /auth`, which MediaMTX calls on the loopback interface, was also answered on the public port. It is now only answered for a loopback caller
- :rocket: The internal Lease token sent to CloudTAK now expires after 2 minutes
- :rocket: `coturn::url` and `MTX_WEBRTCADDITIONALHOSTS` are only written to the MediaMTX config when they are hostnames or addresses
- :white_check_mark: Add tests for the path name check, the segment headers and the segment route Lease check

### v9.20.0 - 2026-12-25

- :bug: The HLS playlist route read a playlist from an outside source with no limit on its size or the time taken, and signed & cached every entry - a logged in user could point a Video Lease at a very large playlist of their own and exhaust the memory & CPU of the Media Server. A playlist is now limited to 1 MB, 5,000 entries and 10 seconds, and a single Lease to 20,000 cached entries - Credit @ferinode - BTY-2026-12-25-Media-Server-Oversized-Playlist
- :bug: A signed variant playlist URL of an outside HLS source was honoured for 12 hours without checking the Lease again - a viewer could keep watching after the Lease expired, was deleted or had its read login changed. The Lease is now checked each time a signed playlist URL is used, and the URL is bound to the read login the Lease had when it was issued - Credit @ferinode - BTY-2026-12-25-Variant-Playlist-Link-Outlives-Lease
- :bug: A Lease source with an uppercase scheme (`HTTP://`) was not recognised as an HLS source and was passed to MediaMTX, which refused it and stopped that round of the path sync. The scheme is now matched in either case, and a path that MediaMTX refuses no longer stops the remaining paths from being synced - BTY-2026-12-25-Uppercase-Source-Scheme-Skips-HLS-Guard
- :bug: The HLS playlist route placed the stream name in the address of its Lease lookup as written - an unauthenticated request with an encoded `../` in the stream name had the Media Server ask CloudTAK for a different route with its internal Lease token, and then fetch the `proxy` address named in the reply. A stream name that is not a single path segment is now refused before any request is made, and a reply that is not the Lease with that stream name is refused - Credit sarungt656@gmail.com - BTY-2026-12-25-Media-Server-Stream-Name-Path-Traversal
- :white_check_mark: Add tests for the playlist limits and the HLS playlist route

### v9.19.0 - 2026-12-25

- :bug: A Video Lease source (RTSP, RTMP or SRT) could answer with a redirect to an internal address, which MediaMTX followed without a check - a user could watch a stream on the internal network through a public address of their own. The MediaMTX build now refuses to connect a source to an internal address, at the moment of connecting and after a redirect - Credit @beartester34 - BTY-2026-12-23-Media-Server-Camera-Redirect-SSRF
- :rocket: Internal sources on the CloudTAK `media::proxy::allow` list are permitted for RTSP, RTMP, SRT and outside HLS sources. The list is read from `GET /api/video/proxy` on every sync - until CloudTAK has that route, every internal source is refused
- :white_check_mark: Add tests for the source address check, run during the image build, and for the allow list sync
- :arrow_up: Update to TypeScript 7
- :rocket: Replace ESLint with type-aware `oxlint`, run before the tests, and fix the issues it reported

### v9.18.0 - 2026-12-24

- :bug: A Video Lease with an outside HLS source was served without checking the read username & password of a secure Lease or its expiration - anyone knowing the path of the Lease could watch it without the password, and after it expired. The playlist route now refuses an expired Lease and requires the read login when the Lease has one - Credit @beartester34 - BTY-2026-12-23-Secure-Lease-Outside-Source-No-Password
- :bug: The `Authorization` header of a viewer is no longer forwarded to an outside HLS source
- :white_check_mark: Add tests for the Lease read checks

### v9.17.0 - 2026-12-24

- :bug: The HLS proxy refuses playlist, segment and redirect addresses on internal networks, and no longer lets a remote playlist name the local MediaMTX output (BTY-2026-06-06-Media-Server-HLS-Segment-SSRF) - Credit @tonghuaroot
- :white_check_mark: Add tests for the HLS proxy address checks
- :arrow_up: Add `@tak-ps/node-safeurl`

### v9.16.0 - 2026-12-03

- :arrow_up: Update MediaMTX to 1.22.1

### v9.15.1 - 2026-11-17

- :bug: Install `libatomic` in the final image so the amd64 Node 26 runtime can start
- :white_check_mark: Build the amd64 and arm64 images in CI and confirm `node` starts

### v9.15.0 - 2026-11-16

- :arrow_up: Update MediaMTX to 1.21.4

### v9.14.0 - 2026-11-06

- :bug: Associate the media EIP from inside the service task (`lib/eip.ts`) and reconcile it every minute so the address follows the task wherever ECS places it; the one-shot host UserData association is removed
- :bug: Enable capacity provider managed termination protection and draining, protect ASG instances from scale-in, and terminate `OldestInstance` so a post-deploy scale-in can no longer remove the host running the new task
- :rocket: Add a container health check on `:9997` and a 300s service health check grace period so deployments wait for the new task to serve before stopping the old one

### v9.13.0 - 2026-11-06

- :arrow_up: Update builder and runtime Node images to `node:26-alpine` (Node 26.13+) to pick up the Brotli decoder fix for CVE-2026-111497 - Closes: https://github.com/dfpc-coe/media-infra/issues/61
- :arrow_up: Update GitHub Actions to `actions/checkout@v7`, `actions/setup-node@v7`, `docker/setup-buildx-action@v4`, `docker/setup-qemu-action@v4`, and `softprops/action-gh-release@v3`
- :rocket: Remove the `wftak-staging` image build from the ECR workflow

### v9.12.1 - 2026-10-15

- :bug: Bump MediaMTX builder image to `golang:1.27-alpine`; MediaMTX v1.21.2 requires Go 1.27

### v9.12.0 - 2026-10-15

- :arrow_up: Update to MediaMTX@1.21.2
- :rocket: Move AWS Secrets from Task Definition's `Environment` to `Secrets` to avoid logging sensitive data in ECS Task logs

### v9.11.0 - 2026-08-11

- :bug: Sync all leases regardless of if they are ephemeral to ensure source based leases are retained

### v9.10.0 - 2026-08-09

- :bug: Pass the upstream MediaMTX error text through to HLS clients when a playlist fetch fails, instead of a generic `Failed to fetch playlist: 500: Internal Server Error`. A codec limit such as `the MPEG-TS variant of HLS supports H264 video only` is now returned as `Stream cannot play: <reason>` - Closes: https://github.com/dfpc-coe/CloudTAK/issues/1641
- :tada: Pin the HLS variant explicitly to `fmp4` in `mediamtx.yml` - unlike `mpegts` (H264 video and MPEG-4 Audio only), fMP4 segments support H265, Opus & more
- :pencil2: Document HLS codec support and the reason `mpegts` is not used in the README

### v9.9.0 - 2026-07-29

- :bug: Fix HLS proxy streams failing with `403 Invalid or expired signed URL` after 10 minutes of playback. A variant playlist URL is a long
lived handle that a player reloads for the life of a live stream, so it is now signed with a session length token rather than a segment length one

### v9.8.1 - 2026-07-29

- :tada: Expose a `MEDIAMTX_LOGLEVEL` environment variable for setting the MediaMTX log level, wired to a new `MediaMTXLogLevel` CloudFormation parameter (replaces `LOG_LEVEL`/`LogLevel`)

### v9.8.0 - 2026-07-25

- :rocket: Add support for multiarch builds and test to ensure no regressions - Closes: https://github.com/dfpc-coe/media-infra/issues/53

### v9.7.0 - 2026-07-23

- :arrow_up: Update to MediaMTX@1.19.2

### v9.6.0 - 2026-07-19

- :rocket: Rewrite build script as typescript
- :tada: Add support for CoTURN configuration

### v9.5.0 - 2026-06-03

- :arrow_up: Update MediaMTX to 1.19
- :bug: Fix internal fetch from https to http to avoid TLS issue

### v9.4.0 - 2026-04-28

- :arrow_up: Update MediaMTX to 1.18

### v9.3.0 - 2026-04-15

- :arrow_up: Update to Typescript 6.0

### v9.2.1 - 2026-03-23

- :rocket: Remove `-Service` postfix from ECS Service Name

### v9.2.0 - 2026-03-18

- :rocket: Update to MediaMTX@1.17

### v9.1.1 - 2026-03-14

- :bug: Fix ESLint Errors

### v9.1.0 - 2026-03-14

- :rocket: Significant improvements to the Proxy API
- :tada: Support MPEG-TS

### v9.0.0 - 2026-02-02

> [!WARNING]
> This version must be deployed into a CloudTAK VPC Environment @ v2.0 or higher.
> https://github.com/dfpc-coe/vpc

- :tada: Update build to use latest VPC@2 managed ECR
- :arrow_up: Update `mediamtx@1.16.0`

### v8.4.0 - 2025-12-29

- :arrow_up: Update `mediamtx@1.15.6`

### v8.3.1 - 2025-12-16

- :rocket: Handle 404 responses from API when generating manifests

### v8.3.0 - 2025-12-15

- :rocket: Migrate Signing to use JsonWebTokens
- :white_check_mark: Add automated CI tests for manifest generation

### v8.2.0 - 2025-12-12

- :bug: Proxy all HLS requests to ensure Authentication data isn't lost on redirects

### v8.1.0 - 2025-12-10

- :bug: Resilient Startup
- :arrow_up: MediaMTX@1.15.5

### v8.0.1 - 2025-11-25

- :rocket: Add additional logging on API Failures

### v8.0.0 - 2025-11-25

> ![!WARNING]
> This version introduces breaking changes to the API_URL environment variable.
> Previously the Media Server expected the full URL including the `/api` prefix.
> From this version onwards, only the base URL should be provided.

- :rocket: Don't expect `/api` prefix in the API_URL

### v7.2.0 - 2025-11-20

- :arrow_up: Update to MediaMTX@1.15.4

### v7.1.0 - 2025-11-18

- :tada: Support additional HLS Streams in proxy

### v7.0.2 - 2025-11-13

- :bug: Fix circular API dependency

### v7.0.0 - 2025-11-13

> [!WARNING]
> This version introduces breaking changes to the Proxy API and HLS Proxying support.
> CloudTAK@12 and above is required to use this version.

- :rocket: Complete NodeJS Proxy API as well as HLS Proxying support

### v6.1.0 - 2025-11-06

- :rocket: Introduce NodeJS Proxy API to intercept and trigage config updates in a future version

### v6.0.0 - 2025-09-22

> [!WARNING]
> The `CLOUDTAK_URL` Env Var is now called `API_URL` for consistency across all CloudTAK services.

### v5.2.0 - 2025-09-22

- :arrow_up: Update MediaMTX@1.15.0

### v5.1.0 - 2025-08-10

- :rocket: Support removing expired leases from the config

### v5.0.0 - 2025-08-10

- :tada: Remove all on disk config in favour of API based sync with the upstream CloudTAK service

### v4.5.0 - 2025-08-09

- :rocket: Change to RunOnInit

### v4.4.0 - 2025-08-09

- :rocket: Allow overriding Health Check Ports/Protocols

### v4.3.0 - 2025-08-08

- :rocket: Use `runOnDemand` with `ffmpeg` for more reliable external stream ingestion

### v4.2.0 - 2025-08-04

- :arrow_up: Update `mediamtx@1.13.1`

### v4.1.0 - 2025-07-07

- :arrow_up: Update `mediamtx@1.13.0`

### v4.0.3 - 2025-06-24

- :rocket: Fix diff generation for config

### v4.0.2 - 2025-06-24

- :rocket: Use unified limit value

### v4.0.1 - 2025-06-24

- :rocket: Fix paging bug in config

### v4.0.0 - 2025-06-12

- :rocket: Migrate to VPC-2.0

### v3.4.0 - 2025-06-09

- :arrow_up: Update to MediaMTX@1.12.3

### v3.3.4 - 2025-04-29

- :bug: Remove process.env.Environment requirement from persist

### v3.3.3 - 2025-04-17

- :tada: Second GHR test

### v3.3.2 - 2025-04-17

- :tada: Second GHR test

### v3.3.1 - 2025-04-17

- :tada: Initial GHR test

### v3.3.0 - 2025-04-14

- :tada: Update MediaMTX@1.12

### v3.2.0

- :tada: Enable Playback API by default

### v3.1.0

- :bug: Small bugs in path generation & diff comparison

### v3.0.0

- :tada: Reverse the management of state, instead checking CloudTAK for a list of Video Leases

### v2.21.0

- :rocket: Add Playback List

### v2.20.1

- :arrow_up: Update Core Deps

### v2.20.0

- :rocket: Ensure `management` User is retained

### v2.19.0

- :arrow_up: Update `mediamtx@1.11.2`

### v2.18.0

- :white_check_mark: Add basic tests of persist script
- :tada: Explicitly add path names to `any` user if there is not another user controlling their access

### v2.17.0

- :arrow_up: Update MediaMTX to `v1.11.1`
- :bug: Fix Lints

### v2.16.0

- :bug: Change DependsOn Strategy

### v2.15.0

- :rocket: Lock to SubnetA for time being to ensure a single EIP can be used for access

### v2.14.0

- :arrow_up: Update `MediaMTX@1.10.0`

### v2.13.1

- :bug: UDP Ports health check on alternate service

### v2.13.0

- :tada: Perform JSON Diff before writing config file if a diff has been detected.
- :rocket: Setup TS Build step and enable in GH Actions
- :rocket: Health Check each individual port/protocol
- :tada: Enable SRT by default

### v2.12.0

- :rocket: Finish persistance script

### v2.11.0

- :rocket: Add persistance script

### v2.10.0

- :rocket: Add KMS Key Alias

### v2.9.1

- :bug: Flip Resource name

### v2.9.0

- :rocket: Remove unused AWS Secret

### v2.8.0

- :rocket: Add RTMP

### v2.7.1

- :bug: Fix bug in password setting

### v2.7.0

- :rocket: Use password from Secret Store

### v2.6.0

- :rocket: Support for proxying HLS Streams

### v2.5.0

- :rocket: Consistent API responses

### v2.4.0

- :rocket: Expose all ports dynamically via PORTS array

### v2.3.0

- :tada: Load Initial Config if one doesn't exist otherwise load from volume

### v2.2.0

- :tada: Add Secret for future API Access

### v2.1.0

- :tada: Add TLS Certificate for API

### v2.0.0

- :rocket: Build out ECS Service
- :tada: **Breaking** Seperate TaskDefinition between `-task` & `-service`

### v1.4.0

- :rocket: Expose API Port
- :tada: Setup EFS for persisant config

### v1.3.0

- :rocket: Deploy behind ELB as ECS Service

### v1.2.0

- :rocket: Cut down config table

### v1.1.0

- :rocket: Add Custom Config File

### v1.0.1

- :rocket: Add releaser

### v1.0.0

- :rocket: Initial Release

