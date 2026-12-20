# Set up TLS with your own certificate authority

With TLS, your browser and your collectors reach Telflo over `https`, and
each one checks that it's really talking to Server_01. You don't need a
certificate from a public authority: you make your own small certificate
authority (CA), and every machine that trusts it trusts Telflo.

You'll make three things:

| What | Where | What it does |
|---|---|---|
| The CA: `ca.crt` and `ca.key` | Server_01 | Signs Telflo's certificate. `ca.crt` is copied to every machine that connects to Telflo. `ca.key` never leaves Server_01. |
| Telflo's certificate: `telflo.crt` and `telflo.key` | Server_01 | Proves to browsers and collectors that they reached Server_01. |
| nginx | Server_01 | Serves Telflo over `https`. |

> [!NOTE]
> **What is nginx?** nginx is a free, open-source web server. Here it's a
> *reverse proxy*: it accepts `https` connections on Server_01, decrypts them
> with Telflo's certificate, and passes them to Telflo on the same machine
> over plain `http`. Telflo itself serves only `http`, on Server_01's own
> loopback address, so nothing reaches it without going through nginx.

nginx serves two addresses, both on Server_01's IP:

- `https://SERVER_01_IP` (port 443): the Telflo web app, its API and the
  Quick Deploy downloads
- `https://SERVER_01_IP:4443`: the agent endpoint the collectors connect to

---

## Part 1: On Server_01

**1. Make the CA**

```bash
# A folder to keep the CA and certificate files in
mkdir -p ~/telflo-tls && cd ~/telflo-tls

# The CA's settings: its name, and that it may sign other certificates
cat > ca.cnf <<'EOF'
[req]
prompt = no
distinguished_name = dn
x509_extensions = v3_ca

[dn]
CN = Telflo walkthrough CA

[v3_ca]
# A CA: it signs certificates, and that's all it does
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
EOF

# Make the CA's private key (ca.key) and its certificate (ca.crt), valid 10 years
openssl req -x509 -newkey rsa:4096 -sha256 -days 3650 -noenc \
  -keyout ca.key -out ca.crt -config ca.cnf

# Only you may read the CA's key
chmod 600 ca.key
```

**2. Make Telflo's certificate**, for Server_01's IP address

```bash
TELFLO_IP=192.168.1.20   # replace with Server_01's IP address

# Work beside the CA
cd ~/telflo-tls

# The certificate's settings: a server's certificate, for Server_01's IP address
cat > telflo.ext <<EOF
basicConstraints = CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
# The address browsers and collectors check it against
subjectAltName = IP:$TELFLO_IP
EOF

# Make Telflo's private key (telflo.key) and a request to sign it (telflo.csr)
openssl req -new -newkey rsa:2048 -noenc \
  -keyout telflo.key -out telflo.csr -subj "/CN=$TELFLO_IP"

# The CA signs the request: Telflo's certificate (telflo.crt), valid 1 year
openssl x509 -req -in telflo.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -days 365 -sha256 -extfile telflo.ext -out telflo.crt

# Check that the CA vouches for the new certificate
openssl verify -CAfile ca.crt telflo.crt
```

The last command prints `telflo.crt: OK`.

**3. Install nginx and give it the certificate**

```bash
# Install nginx (it starts right away)
sudo apt-get install -y nginx

# Copy Telflo's certificate and key where nginx reads them; only root may read the key
sudo install -d -m 755 /etc/nginx/tls
sudo install -m 644 telflo.crt /etc/nginx/tls/telflo.crt
sudo install -m 600 telflo.key /etc/nginx/tls/telflo.key

# nginx's configuration for Telflo: two https ports, each passed on to Telflo
sudo tee /etc/nginx/conf.d/telflo.conf > /dev/null <<'EOF'
# Telflo: the web app, its API and the Quick Deploy downloads.
server {
    # https on port 443, with Telflo's certificate
    listen 443 ssl;
    ssl_certificate     /etc/nginx/tls/telflo.crt;
    ssl_certificate_key /etc/nginx/tls/telflo.key;
    # No size limit here: Telflo's own gateway sets them
    client_max_body_size 0;

    location / {
        # Pass every request on to Telflo's gateway, over plain http on this machine
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host            $host;
        # Tell Telflo the visitor's own address
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}

# Telflo's agent endpoint: the collectors connect here.
server {
    # https on port 4443, with the same certificate
    listen 4443 ssl;
    ssl_certificate     /etc/nginx/tls/telflo.crt;
    ssl_certificate_key /etc/nginx/tls/telflo.key;
    client_max_body_size 0;

    location / {
        # Pass every request on to Telflo's agent endpoint
        proxy_pass http://127.0.0.1:51234;
        proxy_set_header Host $host;
    }
}
EOF

# Check the configuration, then load it
sudo nginx -t
sudo systemctl reload nginx
```

`nginx -t` prints `test is successful`.

Port 8080 is the Telflo web app and port 51234 is its agent endpoint. Both
come up when you install Telflo in Step 3, so until then nginx answers
`502 Bad Gateway`.

Two lines matter:

- `X-Forwarded-For` passes each visitor's own address on to Telflo, which
  limits sign-in attempts per address. Without it, every visitor looks like
  nginx.
- `client_max_body_size 0` lifts nginx's 1 MB limit on a request. Telflo's
  own gateway sets the real limits, up to 11 MB for an upload.

**4. Trust the CA on Server_01**

```bash
# Add the CA to Server_01's list of trusted authorities
sudo cp ca.crt /usr/local/share/ca-certificates/telflo-walkthrough-ca.crt
sudo update-ca-certificates
```

Firefox keeps its own list of authorities. In Firefox's **Settings → Privacy &
Security → Certificates → View Certificates → Authorities**, click
**Import**, pick `~/telflo-tls/ca.crt` and tick **Trust this CA to identify
websites**. Without this, Firefox warns about the certificate each time you
open Telflo. Do the same in the browser of any other computer you use Telflo
from.

---

## Part 2: On Server_02

**5. Copy the CA to Server_02 and trust it**

Server_02 needs a copy of `ca.crt`, the CA's certificate. It isn't secret,
so copying it any way you like is fine. Copy only `ca.crt`, never `ca.key`.

Pick one of these two ways to copy it.

<details>
<summary><b>Way 1: copy and paste its text</b> (no setup needed)</summary>

<br>

On Server_01, print the certificate:

```bash
cat ~/telflo-tls/ca.crt
```

Copy everything it prints, from `-----BEGIN CERTIFICATE-----` through
`-----END CERTIFICATE-----`.

On Server_02, write it to a file:

```bash
sudo tee /usr/local/share/ca-certificates/telflo-walkthrough-ca.crt > /dev/null
```

The command shows no prompt: it's waiting for the text. Paste it, press
**Enter**, then press **Ctrl-D** to finish. Check that the file holds it:

```bash
cat /usr/local/share/ca-certificates/telflo-walkthrough-ca.crt
```

</details>

<details>
<summary><b>Way 2: copy the file with scp</b> (needs SSH on Server_01)</summary>

<br>

Ubuntu's desktop install has no SSH server, so `scp` is refused until
you add one. On Server_01:

```bash
# Install the SSH server and start it now and at every boot
sudo apt-get install -y openssh-server
sudo systemctl enable --now ssh
```

On Server_02:

```bash
TELFLO_IP=192.168.1.20      # replace with Server_01's IP address
SERVER_01_USER=yourname     # replace with your user name on Server_01

# Copy the CA's certificate from Server_01 into Server_02's folder of extra authorities
scp "$SERVER_01_USER@$TELFLO_IP:telflo-tls/ca.crt" /tmp/telflo-ca.crt &&
sudo cp /tmp/telflo-ca.crt /usr/local/share/ca-certificates/telflo-walkthrough-ca.crt
```

</details>

Then, either way, on Server_02:

```bash
# Rebuild Server_02's list of trusted authorities, with the CA in it
sudo update-ca-certificates
```

It prints `1 added`. `0 added` means the file isn't in
`/usr/local/share/ca-certificates/`: copy it again.

**6. Hand the trust to the collector**

The collector runs in a container, and a container doesn't see Server_02's
list of trusted authorities: it has its own. This values file mounts
Server_02's list, now with your CA in it, into the collector:

```bash
# A Helm values file for the collector
cat > ~/telflo-ca-values.yaml <<'EOF'
volumes:
  # Server_02's trusted authorities, mounted read-only over the container's own
  - hostPath: /etc/ssl/certs/ca-certificates.crt
    hostPathType: File
    mountPath: /etc/ssl/certs/ca-certificates.crt
    readOnly: true
EOF
```

The list also holds the public authorities, so the collector can still reach
backends with public certificates.

---

## Part 3: What changes in the walkthrough

**Step 3: install Telflo with the `https` addresses.**

If Telflo is already installed on Server_01 (for example, the plain `http`
install), uninstall it first. The install command refuses to run over an
existing install.

```bash
# The folder the install made (it printed it at the end: "Folder: ...")
cd ~/telflo-compose-*

# Stop Telflo and delete its containers and its data (-v)
docker compose down -v

# Delete the folder, with its .env and secrets/
cd .. && rm -rf telflo-compose-*
```

> [!WARNING]
> This deletes everything in Telflo: accounts, configurations and fleets.
> Collectors installed from it stop connecting: uninstall them too
> (`helm uninstall telflo-node -n telflo-collectors` on Server_02).

Then install it with this command, with Server_01's IP address in both
places:

```sh
# Install Telflo; people reach it at https://YOUR_IP, collectors at https://YOUR_IP:4443
curl -fsSL https://github.com/telflo/telflo/releases/latest/download/install.sh | sh -s -- --email you@example.com --organization "My team" --public-url https://YOUR_IP --agent-url https://YOUR_IP:4443
```

When it finishes, tell Telflo that nginx is in front of it, in the folder
the install made:

```bash
cd telflo-compose-*   # from the folder you ran the install in

# Count two proxies in front of Telflo: nginx and Telflo's own gateway
sed -i 's/^TELFLO_TRUST_PROXY_HOPS=.*/TELFLO_TRUST_PROXY_HOPS=2/' .env

# Restart what the change affects
docker compose up -d
```

Telflo counts the proxies in front of it to find each visitor's address.
nginx is the second one, after Telflo's own gateway.

The link to set the admin password now starts with `https://`. Open it in
the browser where you imported the CA.

**Step 7: add the values file to the Quick Deploy command.** Paste the
Quick Deploy command into a text editor first, and add one line after its
`-f 'telflo-node-values.yaml' \` line:

```sh
  -f 'telflo-node-values.yaml' \
  -f ~/telflo-ca-values.yaml \
```

Then run the whole command on Server_02, from any folder.

> [!WARNING]
> If you set up volume mounts for the fleet in Telflo, add them to
> `telflo-ca-values.yaml` too. Helm replaces the whole `volumes` list with
> the last file's.

**Check from Server_02** that it trusts Telflo:

```bash
TELFLO_IP=192.168.1.20   # replace with Server_01's IP address

# The web app and API (port 443): prints the HTTP status code
curl -sS -o /dev/null -w '%{http_code}\n' "https://$TELFLO_IP/"

# The agent endpoint (port 4443)
curl -sS -o /dev/null -w '%{http_code}\n' "https://$TELFLO_IP:4443/opamp/api/v1"
```

Any HTTP status code, such as `200` or `404`, means it worked. An `SSL
certificate problem` means step 5 didn't take.

---

## Later

- **Telflo's certificate lasts a year.** To renew it, repeat step 2, copy
  the new `telflo.crt` and `telflo.key` into `/etc/nginx/tls/` as in step 3,
  and run `sudo systemctl reload nginx`. The CA lasts ten years, so the
  collectors need no change.
- **Server_01's IP address changes:** make a new certificate for it (step 2),
  copy it to nginx as in step 3, and change Telflo's addresses (see
  [Connecting collectors](../compose.md#connecting-collectors)).
- **More collector machines** each need steps 5 and 6.
- **Keep `ca.key` safe.** Anyone with it can make certificates your machines
  trust.
