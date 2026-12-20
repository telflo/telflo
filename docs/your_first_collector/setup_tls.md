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
| Caddy | Server_01 | Serves Telflo over `https`. |

> [!NOTE]
> **What is Caddy?** Caddy is a free, open-source web server. Here it's a
> *reverse proxy*: it accepts `https` connections on Server_01, decrypts them
> with Telflo's certificate, and passes them to Telflo on the same machine
> over plain `http`. Telflo itself serves only `http`, on Server_01's own
> loopback address, so nothing reaches it without going through Caddy.

Caddy serves two addresses, both on Server_01's IP:

- `https://SERVER_01_IP` (port 443): the Telflo web app, its API and the
  Quick Deploy downloads
- `https://SERVER_01_IP:4443`: the agent endpoint the collectors connect to

---

## Part 1: On Server_01

Set Server_01's IP address once. The commands below use it.

```bash
TELFLO_IP=192.168.1.20   # replace with Server_01's IP address
```

**1. Make the CA**

```bash
mkdir -p ~/telflo-tls && cd ~/telflo-tls
cat > ca.cnf <<'EOF'
[req]
prompt = no
distinguished_name = dn
x509_extensions = v3_ca

[dn]
CN = Telflo walkthrough CA

[v3_ca]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
EOF
openssl req -x509 -newkey rsa:4096 -sha256 -days 3650 -noenc \
  -keyout ca.key -out ca.crt -config ca.cnf
chmod 600 ca.key
```

**2. Make Telflo's certificate**, for Server_01's IP address

```bash
cat > telflo.ext <<EOF
basicConstraints = CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = IP:$TELFLO_IP
EOF
openssl req -new -newkey rsa:2048 -noenc \
  -keyout telflo.key -out telflo.csr -subj "/CN=$TELFLO_IP"
openssl x509 -req -in telflo.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -days 365 -sha256 -extfile telflo.ext -out telflo.crt
openssl verify -CAfile ca.crt telflo.crt
```

The last command prints `telflo.crt: OK`.

**3. Install Caddy and give it the certificate**

```bash
sudo apt-get install -y caddy
sudo install -o root -g caddy -m 644 telflo.crt /etc/caddy/telflo.crt
sudo install -o root -g caddy -m 640 telflo.key /etc/caddy/telflo.key
sudo tee /etc/caddy/Caddyfile > /dev/null <<EOF
https://$TELFLO_IP {
	tls /etc/caddy/telflo.crt /etc/caddy/telflo.key
	reverse_proxy 127.0.0.1:8080
}

https://$TELFLO_IP:4443 {
	tls /etc/caddy/telflo.crt /etc/caddy/telflo.key
	reverse_proxy 127.0.0.1:51234
}
EOF
sudo systemctl restart caddy
```

Port 8080 is the Telflo web app and port 51234 is its agent endpoint. Both
come up when you install Telflo in Step 3, so until then Caddy answers with
an error.

**4. Trust the CA on Server_01**

```bash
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

**5. Copy the CA from Server_01 and trust it**

```bash
TELFLO_IP=192.168.1.20   # replace with Server_01's IP address
scp "$USER@$TELFLO_IP:telflo-tls/ca.crt" /tmp/telflo-ca.crt   # your user on Server_01, if it differs
sudo cp /tmp/telflo-ca.crt /usr/local/share/ca-certificates/telflo-walkthrough-ca.crt
sudo update-ca-certificates
```

Copy only `ca.crt`, never `ca.key`.

**6. Hand the trust to the collector**

The collector runs in a container, and a container doesn't see Server_02's
list of trusted authorities: it has its own. This values file mounts
Server_02's list, now with your CA in it, into the collector:

```bash
cat > ~/telflo-ca-values.yaml <<'EOF'
volumes:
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

**Step 3: install Telflo with the `https` addresses.** Use this command
instead, with Server_01's IP address in both places:

```sh
curl -fsSL https://github.com/telflo/telflo/releases/latest/download/install.sh | sh -s -- --email you@example.com --organization "My team" --public-url https://YOUR_IP --agent-url https://YOUR_IP:4443
```

When it finishes, tell Telflo that Caddy is in front of it, in the folder
the install made:

```bash
cd telflo-compose-*   # from the folder you ran the install in
sed -i 's/^TELFLO_TRUST_PROXY_HOPS=.*/TELFLO_TRUST_PROXY_HOPS=2/' .env
docker compose up -d
```

Telflo counts the proxies in front of it to find each visitor's address.
Caddy is the second one, after Telflo's own gateway.

The link to set the admin password now starts with `https://`. Open it in
the browser where you imported the CA.

**Step 7: add the values file to the Quick Deploy command.** On Server_02,
in your home folder, add `-f telflo-ca-values.yaml` after the Quick Deploy
values file:

```sh
  -f 'telflo-node-values.yaml' \
  -f telflo-ca-values.yaml \
```

> [!WARNING]
> If you set up volume mounts for the fleet in Telflo, add them to
> `telflo-ca-values.yaml` too. Helm replaces the whole `volumes` list with
> the last file's.

**Check from Server_02** that it trusts Telflo:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' "https://$TELFLO_IP/"
curl -sS -o /dev/null -w '%{http_code}\n' "https://$TELFLO_IP:4443/opamp/api/v1"
```

Any HTTP status code, such as `200` or `404`, means it worked. An `SSL
certificate problem` means step 5 didn't take.

---

## Later

- **Telflo's certificate lasts a year.** To renew it, repeat step 2, copy
  the new `telflo.crt` and `telflo.key` into `/etc/caddy/` as in step 3, and
  run `sudo systemctl reload caddy`. The CA lasts ten years, so the
  collectors need no change.
- **Server_01's IP address changes:** make a new certificate for it (step 2)
  and change the Caddyfile and Telflo's addresses (see
  [Connecting collectors](../compose.md#connecting-collectors)).
- **More collector machines** each need steps 5 and 6.
- **Keep `ca.key` safe.** Anyone with it can make certificates your machines
  trust.
