package com.companionintelligence.scan.aura

import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.*
import android.net.Uri
import android.os.Bundle
import android.text.Html
import android.text.method.LinkMovementMethod
import android.view.*
import android.widget.*
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.*
import java.io.File

// Moving an offline walk into a private library does not submit it for reconstruction.
internal fun walkTransferLabel(photos: Int, connected: Boolean, pending: Boolean): String? = when {
    photos <= 0 -> null
    !connected -> "Connect a server"
    photos < 8 -> null
    pending -> "Finish upload and reconstruct"
    else -> "Send for reconstruction"
}

class ScanActivity : ComponentActivity() {
    private val ui by lazy { ScanUi(this) }
    private val libraryRoot by lazy { File(filesDir, "walks") }
    private lateinit var store: WalkStore
    private var walk: AuraWalk? = null
    private var panel: WalkPanel? = null
    private var onBack: () -> Unit = { finish() }
    private var revision = 0
    private var busy = false
    private var pendingStart = false
    private var qr: AuraQr? = null
    private var pendingQr: (() -> Unit)? = null
    private var settingsJob: Job? = null
    private var statusJob: Job? = null
    private val cameraGrant = registerForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        val action = pendingQr
        pendingQr = null
        if (allowed) action?.invoke()
        else Toast.makeText(this, "Allow Camera to scan a code or enter it manually.", Toast.LENGTH_LONG).show()
    }
    private var token = ""
    private var origin = ""
    private var selectedModel: String? = null
    private val requested = arrayOf("android.permission.CAMERA", "android.permission.HEAD_TRACKING")
    private val permissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (granted()) {
            pendingStart = true
            if (hasWindowFocus()) chooseDelivery()
        } else home("Camera and head tracking are both needed. Allow them in the app permissions to start.")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setBackgroundDrawableResource(android.R.color.black)
        // The old URL preference is not evidence of a signed-in account.
        getSharedPreferences("scanner", MODE_PRIVATE).edit().remove("origin").apply()
        store = WalkStore(libraryRoot)
        setRecentsScreenshotEnabled(false)
        onBackPressedDispatcher.addCallback(this) { if (!busy) onBack() }
        home()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && pendingStart && granted()) chooseDelivery()
    }

    override fun onStop() {
        pendingStart = false
        settingsJob?.cancel()
        statusJob?.cancel()
        if (qr != null) onBack()
        stopWalk()
        super.onStop()
    }

    private fun advancePage() {
        statusJob?.cancel()
        statusJob = null
        revision++
    }

    private fun page(title: String, back: (() -> Unit)? = null): LinearLayout = with(ui) {
        advancePage()
        onBack = back ?: { finish() }
        val root = box()
        val heading = label(title, 26, MILK, true).apply {
            isAccessibilityHeading = true
            if (back == null) {
                setCompoundDrawablesRelative(mark(), null, null, null)
                compoundDrawablePadding = dp(12)
            }
        }
        val top = when {
            back != null -> columns(action("‹  Back") { if (!busy) back() }, heading, 400, 16, .42f)
            busy -> heading
            else -> columns(heading, action("Settings") { if (!busy) settings() }, 435, 16, 2f)
        }
        if (top is LinearLayout) top.gravity = Gravity.CENTER_VERTICAL
        root.put(top)
        val content = box()
        root.put(content, 20)
        val scroll = ScrollView(this@ScanActivity).apply {
            setBackgroundColor(INK)
            inset(this)
            addView(root)
        }
        setContentView(scroll)
        content
    }

    private fun home(message: String = "") = with(ui) {
        val content = page("Companion Scan")
        val stamp = revision
        if (message.isNotBlank()) content.put(label(message,18,WARN))
        val hero = box().apply {
            setPadding(dp(24),dp(22),dp(24),dp(24))
            background = glass()
        }
        hero.put(label("Scan a room",30,MILK,true))
        hero.put(label("Move slowly and keep part of the last view in sight.",19,SOFT),12)
        hero.put(action("Start scan", main = true) { startScan() },22)
        val status = when {
            origin.isBlank() -> "Offline walks are shared on this XREAL profile. Sign in first for a private library."
            token.isBlank() -> "Connected without sign-in. Walks are shared on this server and profile."
            else -> "Private library on XREAL. Choose live upload or send later."
        }
        hero.put(label(status,18,SOFT),16)
        hero.put(label("",18,SOFT).apply {
            text = Html.fromHtml(
                """This application runs on <a href="https://play.google.com/store/apps/details?id=com.google.ar.core">Google Play Services for AR (ARCore)</a>, which is provided by Google and governed by the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>. The <a href="https://policies.google.com/terms">Google Terms of Service</a> apply.""",
                Html.FROM_HTML_MODE_LEGACY
            )
            setLinkTextColor(MINT)
            movementMethod = LinkMovementMethod.getInstance()
        },18)
        val library = box()
        library.put(label(if (token.isBlank()) "On this device" else "My walks on XREAL",22,MINT,true).apply { isAccessibilityHeading = true })
        content.put(columns(hero, library), if (message.isBlank()) 0 else 16)
        lifecycleScope.launch {
            val items = withContext(Dispatchers.IO) { store.entries() }
            if (revision != stamp) return@launch
            if (items.isEmpty()) library.put(label("Your saved walks will appear here.",18,SOFT),12)
            items.forEach { item ->
                val count = if (item.photos.size == 1) "1 photo" else "${item.photos.size} photos"
                val detail = count + if (item.recovered) "  ·  Partial" else ""
                library.put(action("${item.title}\n$detail") { review(item) }.apply {
                    gravity = Gravity.START or Gravity.CENTER_VERTICAL
                },12)
            }
        }
        Unit
    }

    private fun granted() = requested.all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    private fun startScan() {
        if (busy || walk != null) return
        if (granted()) chooseDelivery() else permissions.launch(requested)
    }

    private fun stopWalk() {
        panel?.finishing()
        walk?.stop()
    }

    private fun destination(address: String): String =
        if (address == "http://127.0.0.1:18719") "the connected Mac over USB" else address

    private fun chooseDelivery() {
        pendingStart = false
        if (isDestroyed || isFinishing || walk != null || busy) return
        if (origin.isEmpty()) return begin(null)
        val client = runCatching { AuraServer(origin, token) }.getOrNull() ?: return begin(null)
        AlertDialog.Builder(this).setTitle("Send photos while scanning?")
            .setMessage("Send photos and camera poses to ${destination(client.origin)} during this walk. A copy stays on XREAL. Start reconstruction in review.")
            .setNegativeButton("Local only") { _, _ -> begin(null) }
            .setPositiveButton("Send live") { _, _ -> begin(client) }
            .show()
    }

    private fun begin(client: AuraServer?) {
        if (isDestroyed || isFinishing || walk != null || busy) return
        val dir = runCatching { store.allocate() }.getOrElse { home("Check storage. A walk needs at least 100 MB free."); return }
        advancePage()
        onBack = ::stopWalk
        val live = WalkPanel(this, ::stopWalk)
        panel = live
        setContentView(live)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val delivery = client?.let {
            val stream = it.live(dir)
            live.upload(0, false)
            WalkDelivery(lifecycleScope, stream::send, stream::cancel) { sent, paused ->
                if (panel === live) live.upload(sent, paused)
            }
        }
        walk = AuraWalk(this, dir, object : AuraWalk.Listener {
            override fun onProgress(frames: Int, tracked: Boolean, epoch: Int, guidance: String, x: Float, z: Float) {
                if (panel !== live) return
                delivery?.offer(frames)
                live.update(frames, tracked, epoch, guidance, x, z)
            }
            override fun onPreview(image: Bitmap) { if (panel === live) live.preview(image) }
            override fun onFinished(frames: Int, error: String?) {
                if (panel !== live || isDestroyed) return
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                live.finishing()
                walk = null
                busy = true
                lifecycleScope.launch {
                    val sent = delivery?.finish(frames)
                    panel = null
                    val item = withContext(Dispatchers.IO) {
                        if (frames > 0 && error == null) runCatching { store.complete(dir) }
                        runCatching { store.read(dir) }.getOrNull()
                    }
                    busy = false
                    if (item == null || item.photos.isEmpty()) home(error ?: "No photos yet. Wait for tracking before finishing.")
                    else {
                        val note = error ?: "Saved on XREAL."
                        val receipt = if (sent == null) "" else " Server confirmed $sent of $frames photos."
                        review(item, note + receipt)
                    }
                }
            }
        })
        walk!!.start()
    }

    private fun review(item: WalkStore.Entry, note: String = "", initial: Int = 0): Unit = with(ui) {
        if (!store.owns(item.dir)) return home()
        val content = page(item.title) { home() }
        if (note.isNotBlank()) content.put(label(note,17,if (item.recovered) WARN else MINT,true))
        val frame = ImageView(this@ScanActivity).apply {
            scaleType = ImageView.ScaleType.FIT_CENTER
            background = shape(SEA)
        }
        val position = label("",16,MILK,true).apply { gravity = Gravity.CENTER }
        var idx = 0
        var loading: Job? = null
        fun show(i: Int) {
            idx = (i + item.photos.size) % item.photos.size
            val current = item.photos[idx]
            position.text = "Photo ${idx+1} / ${item.photos.size}"
            frame.contentDescription = position.text
            loading?.cancel()
            loading = lifecycleScope.launch {
                val bitmap = withContext(Dispatchers.IO) {
                    BitmapFactory.decodeFile(current.path, BitmapFactory.Options().apply { inSampleSize = 2 })
                }
                frame.setImageBitmap(bitmap)
            }
        }
        val gallery = box()
        gallery.put(frame, size = 226)
        gallery.put(position,12)
        gallery.put(columns(
            action("Previous") { show(idx-1) },
            action("Next") { show(idx+1) },
            minimum=278, gap=12
        ),12)
        val options = box()
        val canSend = item.photos.size >= 8
        val pending = AuraServer.hasPendingUpload(item.dir)
        val detail = when {
            !canSend && origin.isBlank() -> "Connect to move this walk into your library and ask about a photo. Reconstruction needs at least 8 photos."
            !canSend && pending -> "Partial upload. This walk has fewer than 8 photos and cannot be reconstructed."
            !canSend -> "Use at least 8 overlapping photos to reconstruct."
            pending -> "Check the server copy, send missing photos and start reconstruction. Camera calibration is estimated."
            else -> "Ready to send for 3D reconstruction. Camera calibration is estimated."
        }
        options.put(label(detail,16,SOFT))
        walkTransferLabel(item.photos.size, origin.isNotBlank(), pending)?.let { actionName ->
            options.put(action(actionName,true) {
                if (origin.isEmpty()) settings(item) else confirmUpload(item)
            },12)
        }
        if (pending && origin.isNotBlank()) {
            options.put(action("Withdraw server upload", danger=true) { confirmWithdraw(item) },12)
        }
        if (origin.isNotBlank()) {
            options.put(action(if (token.isEmpty()) "Identify objects in photo" else "Ask Companion about photo") {
                ask(item, idx)
            },12)
        }
        options.put(action("Start another scan") { startScan() },12)
        options.put(columns(
            action("Rename") { rename(item) },
            action("Delete",danger=true) { delete(item) },
            minimum=265, gap=12
        ),12)
        content.put(columns(gallery,options,weight=1.1f),if (note.isBlank()) 0 else 16)
        show(initial)
    }

    private fun ask(item: WalkStore.Entry, index: Int) = with(ui) {
        val server = AskPhoto(origin, token)
        val model = selectedModel
        val signedIn = token.isNotBlank()
        val content = page(if (signedIn) "Ask Companion" else "Identify objects") { review(item,initial=index) }
        content.put(label("Photo ${index+1} of ${item.photos.size}   ·   ${item.title}",17,MINT,true))
        val dest = if (origin == "http://127.0.0.1:18719") "your Mac over USB" else origin
        content.put(label("Send this photo to $dest for analysis by its vision model. A single image can suggest object labels but cannot verify positions or dimensions.",16,SOFT),10)
        val prompt = editor("Question about this photo", "What can you see here?")
        if (signedIn) content.put(prompt,16)
        val result = label("",18)
        val submit = action(if (signedIn) "Send photo and ask" else "Send this photo",true) {
            if (busy) return@action
            val question = prompt.text.toString().trim()
            if (question.length !in 1..1000) {
                result.text = "Enter a question up to 1,000 characters."
                return@action
            }
            busy = true
            result.text = "Looking at this photo…"
            lifecycleScope.launch {
                try {
                    result.text = runInterruptible(Dispatchers.IO) { server.ask(item.photos[index], question, model) }
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    result.text = failure(e)
                } finally { busy = false }
            }
        }
        content.put(submit,12)
        content.put(result,18)
        Unit
    }

    private fun rename(item: WalkStore.Entry) = with(ui) {
        val field = editor("Room name",item.title)
        AlertDialog.Builder(this@ScanActivity).setTitle("Rename this walk").setView(field)
            .setNegativeButton("Cancel",null).setPositiveButton("Save") { _,_ ->
                runCatching { store.rename(item.dir,field.text.toString()); store.read(item.dir) }
                    .onSuccess { review(it) }.onFailure { review(item,"Could not rename the walk.") }
            }.show()
        Unit
    }

    private fun delete(item: WalkStore.Entry) {
        val remote = if (AuraServer.hasPendingUpload(item.dir))
            "Your unfinished upload will stay on the server. Withdraw it first to remove that copy too."
        else "Copies sent to a server stay there."
        AlertDialog.Builder(this).setTitle("Delete this walk from XREAL?")
            .setMessage("This removes all ${item.photos.size} photos on this device. $remote")
            .setNegativeButton("Keep",null).setPositiveButton("Delete") { _,_ ->
                runCatching { store.delete(item.dir) }.onSuccess { home() }.onFailure { home("Some files could not be removed.") }
            }.show()
    }

    private fun settings(item: WalkStore.Entry? = null, scannedHost: String? = null, inviteCode: String? = null): Unit = with(ui) {
        val leave: () -> Unit = { if (item == null) home() else review(item) }
        val content = page("Settings", leave)
        val ticket = revision
        val host = editor("https://your-scan-server",origin).apply { inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI }
        val code = editor("Invitation code (optional)").apply {
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        }
        val cancel = action("Cancel connection") { settingsJob?.cancel() }.apply { visibility = View.GONE }
        val status = label("Open quick sign-in on your Scan server, then scan its QR or enter the eight letters.",18,SOFT).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        content.put(status)
        content.put(cancel,12)
        fun connect(address: String, invite: String) {
            if (busy || ticket != revision) return
            val client = runCatching { AuraServer(address,if (address == origin && invite.isEmpty()) token else "") }.getOrElse {
                status.text = "Enter an HTTPS server address without a path."
                return
            }
            busy = true
            host.isEnabled = false
            code.isEnabled = false
            status.text = "Checking server…"
            cancel.visibility = View.VISIBLE
            settingsJob = lifecycleScope.launch {
                try {
                    val result = runInterruptible(Dispatchers.IO) {
                        val bearer = if (invite.isNotBlank()) client.pair(invite) { digits ->
                            runOnUiThread {
                                if (ticket == revision && busy) status.text = "Match $digits on your computer and approve sign-in."
                            }
                        } else if (address == origin) token else ""
                        bearer to AuraServer(client.origin, bearer).library(libraryRoot)
                    }
                    if (ticket != revision) return@launch
                    origin = client.origin
                    selectedModel = null
                    token = result.first
                    store = result.second
                    busy = false
                    home(if (token.isBlank()) "Connected without sign-in." else "Signed in.")
                    // Only a request from one offline walk can offer this transfer. A login
                    // from the home screen never adopts or displays another library's content.
                    if (item != null && WalkStore(libraryRoot).owns(item.dir)) confirmMove(item)
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    status.text = failure(e)
                } finally {
                    if (!isActive) status.text = "Connection cancelled."
                    host.isEnabled = true
                    code.isEnabled = true
                    cancel.visibility = View.GONE
                    busy = false
                }
            }
        }
        val scanQr = action("Scan QR", main = true) {
            if (busy || revision != ticket) return@action
            val open: () -> Unit = open@{
                if (busy || revision != ticket) return@open
                val screen = page("Point at your sign-in QR") {
                    qr?.stop()
                    qr = null
                    settings(item)
                }
                val text = label("Look at the quick sign-in QR on your computer. The camera searches for 30 seconds. No photo is saved.",20,MINT)
                screen.put(text,16)
                val cameraPage = revision
                qr = AuraQr(this@ScanActivity, { address, invite ->
                    if (cameraPage == revision) {
                        qr = null
                        text.text = "Sign in to $address?"
                        screen.put(label("Continue only if this is your Scan server.",17,SOFT),12)
                        screen.put(action("Continue",true) {
                            if (!busy) {
                                settings(item,address,invite)
                            }
                        },14)
                    }
                }, { error ->
                    if (cameraPage == revision) {
                        qr = null
                        text.text = error
                    }
                })
                qr?.start()
            }
            if (checkSelfPermission(requested[0]) == PackageManager.PERMISSION_GRANTED) open()
            else {
                pendingQr = open
                cameraGrant.launch(requested[0])
            }
        }
        val state = when {
            token.isNotEmpty() -> "Signed in"
            origin.isNotEmpty() -> "No sign-in"
            else -> "Offline"
        }
        content.put(setting("Account", label(state), scanQr), 18)
        if (token.isNotBlank()) {
            val current = label(selectedModel ?: "Server default")
            content.put(setting("AI model", current, action("Choose") {
                if (busy || ticket != revision) return@action
                val client = AuraServer(origin, token)
                busy = true
                status.text = "Checking available models…"
                cancel.visibility = View.VISIBLE
                settingsJob = lifecycleScope.launch {
                    try {
                        val models = runInterruptible(Dispatchers.IO) { client.models() }
                        if (revision != ticket) return@launch
                        status.text = "Choose a model for photo questions."
                        val options = models.mapIndexed { i, id -> if (i == 0) "Server default · $id" else id }
                        AlertDialog.Builder(this@ScanActivity).setTitle("Ask Companion")
                            .setItems(options.toTypedArray()) { _, index ->
                                if (ticket == revision) {
                                    selectedModel = models[index].takeUnless { index == 0 }
                                    current.text = selectedModel ?: "Server default"
                                    status.text = "Model saved for this sign-in."
                                }
                            }.setNegativeButton("Cancel", null).show()
                    } catch (e: Exception) {
                        if (e is CancellationException) throw e
                        status.text = "Could not load models. Check your connection or sign in again."
                    } finally {
                        if (!isActive) status.text = "Model selection cancelled."
                        cancel.visibility = View.GONE
                        busy = false
                    }
                }
            }), 12)
        }
        content.put(setting("Scan server", host, action("Use Mac over USB") {
            if (!busy) {
                host.setText("http://127.0.0.1:18719")
                code.setText("")
                connect(host.text.toString(), "")
            }
        }), 12)
        content.put(setting("Manual code", code, action("Connect") {
            connect(host.text.toString().trim(), code.text.toString().trim())
        }), 12)
        if (origin.isNotEmpty()) content.put(setting("Session", label(destination(origin), 18, SOFT),
            action(if (token.isBlank()) "Disconnect" else "Sign out") {
                if (!busy) {
                    token = ""
                    selectedModel = null
                    origin = ""
                    store = WalkStore(libraryRoot)
                    home()
                }
            }), 12)
        content.put(label("Sign out to hide private walks. Reconnect the same account and server to see them again.",18,SOFT),16)
        content.put(setting("About", label("Home Space"), action("Third-party notices") {
            if (busy || revision != ticket) return@action
            val body = label("Opening notices…", 18, MILK).apply { setTextIsSelectable(true) }
            val scroll = ScrollView(this@ScanActivity).apply {
                setBackgroundColor(INK)
                setPadding(dp(20), dp(16), dp(20), dp(16))
                addView(body)
            }
            val dialog = AlertDialog.Builder(this@ScanActivity).setTitle("Third-party notices")
                .setView(scroll).setPositiveButton("Done", null).show()
            lifecycleScope.launch {
                val text = withContext(Dispatchers.IO) {
                    try {
                        assets.open("THIRD-PARTY-NOTICES.txt").bufferedReader().use { it.readText() }
                    } catch (_: java.io.IOException) {
                        "Could not open the notices in this build."
                    }
                }
                if (ticket == revision && dialog.isShowing) body.text = text
            }
        }), 16)
        if (scannedHost != null && inviteCode != null) {
            host.setText(scannedHost)
            connect(scannedHost, inviteCode)
        }
    }

    private fun confirmMove(item: WalkStore.Entry) {
        val destinationStore = store
        AlertDialog.Builder(this).setTitle("Move the selected offline walk?")
            .setMessage("Move this walk into the connected library on XREAL for ${destination(origin)}. No photos are sent until you choose to upload.")
            .setNegativeButton("Keep offline", null)
            .setPositiveButton("Move to library") { _, _ ->
                if (store === destinationStore) {
                    runCatching { store.importOffline(item.dir) }
                        .onSuccess { review(it) }
                        .onFailure { home("Could not move this walk. Your photos were not uploaded.") }
                }
            }.show()
    }

    private fun failure(error: Exception): String = when (error) {
        is java.net.ConnectException, is java.net.UnknownHostException -> "Server unreachable. Check the USB cable or server address."
        is java.net.SocketTimeoutException -> "Connection timed out. Try again."
        is java.io.IOException -> when (error.message) {
            "Sign in to the Scan server again." -> "Sign in to the Scan server again."
            "This sign-in expired. Get a fresh code." -> "This sign-in expired. Get a fresh code."
            "Choose quick sign-in on the computer." -> "Choose quick sign-in on the computer."
            else -> "Server request failed. Check your connection and try again."
        }
        is IllegalStateException -> error.message?.take(100) ?: "Check the server and try again."
        else -> "Connection failed. Check the server, sign-in and invitation code."
    }

    private fun confirmWithdraw(item: WalkStore.Entry) {
        if (busy) return
        val client = AuraServer(origin, token)
        AlertDialog.Builder(this).setTitle("Withdraw this upload?")
            .setMessage("Remove the unfinished upload from ${destination(client.origin)}. Keep the photos on XREAL.")
            .setNegativeButton("Keep",null)
            .setPositiveButton("Withdraw") { _, _ ->
                if (busy) return@setPositiveButton
                busy = true
                val content = page("Withdrawing upload")
                with(ui) { content.put(label("Checking the original server and account…",18,MINT),12) }
                lifecycleScope.launch {
                    try {
                        runInterruptible(Dispatchers.IO) { client.withdraw(item.dir) }
                        review(item, "Upload withdrawn. Photos kept on XREAL.")
                    } catch (e: Exception) {
                        if (e is CancellationException) throw e
                        review(item, "Withdrawal unconfirmed. " + failure(e))
                    } finally { busy = false }
                }
            }.show()
    }

    private fun confirmUpload(item: WalkStore.Entry) {
        if (busy) return
        val client = AuraServer(origin,token)
        val operation = if (AuraServer.hasPendingUpload(item.dir)) "Check the existing upload and send any missing photos" else "Send ${item.photos.size} photos"
        AlertDialog.Builder(this).setTitle("Start reconstruction?")
            .setMessage("$operation with camera estimates, positions and the walk name to ${destination(client.origin)} for processing. The original stays on XREAL.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Send") { _,_ -> transfer(item,client) }.show()
    }

    private fun transfer(item: WalkStore.Entry, client: AuraServer) = with(ui) {
        if (busy) return@with
        busy = true
        val content = page("Sending walk")
        val status = label("Checking the saved photos…",20,MINT,true)
        val progress = ProgressBar(this@ScanActivity,null,android.R.attr.progressBarStyleHorizontal).apply {
            max = item.photos.size
            progressTintList = android.content.res.ColorStateList.valueOf(MINT)
        }
        content.put(status,16)
        content.put(progress,14)
        content.put(label("Leave Scan open until the server confirms the save.",16,SOFT),14)
        lifecycleScope.launch {
            try {
                val id = runInterruptible(Dispatchers.IO) {
                    client.upload(item.dir,item.title) { sent,total ->
                        runOnUiThread {
                            status.text = if (sent == total) "Confirming the save…" else "$sent of $total photos"
                            progress.progress = sent
                        }
                    }
                }
                val done = page("Saved to Scan") { home() }
                done.put(label(item.title,24,MINT,true),12)
                done.put(label("The server confirmed all ${item.photos.size} photos. Open the editor to check reconstruction progress.",18,SOFT),14)
                val stamp = revision
                val info = label("Checking reconstruction…",16,MINT)
                fun refresh() {
                    if (revision != stamp || statusJob?.isActive == true) return
                    statusJob = lifecycleScope.launch {
                        try {
                            val message = runInterruptible(Dispatchers.IO) { client.reconstructionStatus(id) }
                            if (revision == stamp) info.text = message
                        } catch (e: Exception) {
                            if (e is CancellationException) throw e
                            if (revision == stamp) info.text = "Saved. Reconstruction status unavailable."
                        }
                    }
                }
                done.put(info,12)
                done.put(action("Check reconstruction") { refresh() },12)
                refresh()
                done.put(action("Open web editor",true) {
                    val uri = Uri.parse(client.origin + "/viewer.html").buildUpon().appendQueryParameter("world","default").appendQueryParameter("scan",id).appendQueryParameter("edit","1").build()
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW,uri)) }.onFailure { home("No browser available.") }
                },18)
                done.put(action("New walk") { startScan() },12)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                review(item, failure(e) + " Your walk is saved locally.")
            } finally { busy = false }
        }
        Unit
    }
}
