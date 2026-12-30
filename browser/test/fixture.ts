import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

const html = `<!doctype html><html lang="en"><title>Local fixture</title><body>
<h1>Browser test</h1><p id="saved"></p>
<form><input type="search" placeholder="Query" value="not-for-model"><button type="button">Save</button></form>
<a href="/next">Next</a><a href="https://other.invalid">Other</a>
<textarea>secret-draft</textarea><span hidden>hidden-note</span>
<button id="pointer" style="position:fixed;inset:45%" onclick="document.title='Clicked';document.querySelector('input').focus()">Click</button>
<div style="height:110vh"></div><p>Below fold</p>
<script>
const saved=document.getElementById('saved');
saved.textContent=localStorage.getItem('marker')||'Fresh';
document.querySelector('button').onclick=()=>{
 saved.textContent=document.querySelector('input').value;
 localStorage.setItem('marker',saved.textContent);
};
</script></body></html>`;

export async function fixture() {
	const server = createServer((req, res) => {
		res.setHeader("Content-Type", "text/html");
		switch (req.url) {
			case "/scroll":
				return res.end(`<!doctype html><title>Top</title>
                    <style>body{height:350vh;background:linear-gradient(white,skyblue)}button{position:fixed;inset:45%}</style>
                    <h1>Scroll this page</h1><button>Tap</button>
                    <script>
                    let taps=0;
                    document.querySelector('button').onclick=()=>{document.title='Tap '+(++taps)};
                    onscroll=()=>{document.title=scrollY>60?'Scrolled':'Top'};
                    </script>`);
			case "/verify":
				return res.end("<title>Verification</title><h1>Verify you are human</h1><button>Continue</button>");
			case "/limited":
				res.statusCode = 429;
				return res.end("<title>Limited</title>Try later");
			case "/unsafe":
				return res.end(
					'<title>Different target</title><form method="post" action="https://other.invalid/"><input type="password"></form>',
				);
			case "/signin":
				return res.end(`<!doctype html><title>Sign in</title><h1>Sign in</h1>
                    <form method="post"><label>Email<input autocomplete="username" type="email"></label>
                    <label>Password<input type="password" autocomplete="current-password"></label>
                    <button>Continue</button></form>
                    <script>
                    const form=document.querySelector('form');
                    form.onsubmit=(event)=>{event.preventDefault();document.title='Submitted'};
                    form.onchange=()=>{if(form.elements[0].value==='demo@example.test'&&form.elements[1].value==='sample-for-login-test'){
                        document.title='Ready to submit';
                        if(location.hash==='#remove')form.remove();
                    }};
                    </script>`);
			case "/login":
				return res.end('<title>Login</title><input type="password" value="private"><button>Continue</button>');
			case "/next":
				return res.end("<title>Next</title><h1>Next page</h1>");
			default:
				return res.end(html);
		}
	}).listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	return { origin: `http://127.0.0.1:${address.port}`, close: () => server.close() };
}
