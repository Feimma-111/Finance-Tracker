-- Finance Tracker.app when it opens your browser. (With requirements-mac.txt
-- installed it has a window of its own instead: deploy/mac-window.py.)
--
-- Opening it starts the web app (unless it's already running), waits until it
-- answers, and opens the dashboard in your browser. It stays in the Dock while
-- the server runs: click the icon again to reopen the dashboard, and quit it
-- (Cmd-Q, or Dock -> Quit) to stop the server it started. The server's output
-- goes to ~/Library/Logs/Finance Tracker.log (Console.app shows it).
--
-- deploy/make-mac-app.sh compiles this, filling in the project folder and port.
-- No "property" here on purpose: a signed app that saves properties back into
-- itself on quit breaks its own signature.

global appURL, serverPid

on run
	set appURL to "http://127.0.0.1:__PORT__"
	set serverPid to ""
	set project to projectFolder()
	if project is "" then
		display dialog "Couldn't find the Finance Tracker folder. Run deploy/make-mac-app.sh again from the project folder." buttons {"OK"} default button 1 with icon stop with title "Finance Tracker"
		quit
		return
	end if
	if not serverUp() then
		if not fileExists(project & "/frontend/dist/index.html") then
			display dialog "The website hasn't been built yet. Double-click Finance Tracker.command once (it builds it), then use this app." buttons {"OK"} default button 1 with icon caution with title "Finance Tracker"
			quit
			return
		end if
		set logFile to "\"$HOME/Library/Logs/Finance Tracker.log\""
		-- Only python goes in the background (not the "cd ... &&" before it), so this
		-- returns at once, and $! is the server itself, which quitting stops.
		set serverPid to do shell script "cd " & quoted form of project & " || exit 1; echo \"--- started $(date)\" >> " & logFile & "; nohup .venv/bin/python main.py --web --port __PORT__ >> " & logFile & " 2>&1 < /dev/null & echo $!"
		-- Wait for it to answer (up to 30 seconds); stop early if it crashed.
		repeat 60 times
			if serverUp() then exit repeat
			if not processAlive(serverPid) then exit repeat
			delay 0.5
		end repeat
		if not serverUp() then
			set serverPid to ""
			display dialog "Finance Tracker didn't start. What went wrong is in ~/Library/Logs/Finance Tracker.log (open it with Console)." buttons {"OK"} default button 1 with icon stop with title "Finance Tracker"
			quit
			return
		end if
	end if
	open location appURL
end run

-- Clicking the Dock icon while it's open: show the dashboard again.
on reopen
	open location appURL
end reopen

on quit
	-- Only stop a server this app started (not one from Finance Tracker.command).
	if serverPid is not "" then
		try
			do shell script "kill " & serverPid
		end try
	end if
	continue quit
end quit

-- Where the project is: the folder this app sits in, if that's the project;
-- otherwise the folder it was built in (so it also works from Applications).
on projectFolder()
	set here to do shell script "dirname " & quoted form of POSIX path of (path to me)
	if fileExists(here & "/main.py") then return here
	if fileExists("__PROJECT__/main.py") then return "__PROJECT__"
	return ""
end projectFolder

on fileExists(somePath)
	try
		do shell script "test -e " & quoted form of somePath
		return true
	on error
		return false
	end try
end fileExists

on serverUp()
	try
		-- This address answers without the passcode, and only Finance Tracker's answer
		-- has "passcode_set" in it (another program could be on this port).
		do shell script "curl -sf -m 1 " & appURL & "/api/auth/status | grep -q passcode_set"
		return true
	on error
		return false
	end try
end serverUp

on processAlive(pid)
	try
		do shell script "kill -0 " & pid
		return true
	on error
		return false
	end try
end processAlive
