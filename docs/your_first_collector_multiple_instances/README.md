# Your First Collector in Telflo

In this walkthrough you'll deploy Telflo and a collector that Telflo manages.
You'll start with two Ubuntu 26.04 VMs: one runs Telflo, the other runs a
small Kubernetes cluster with an agent collector.

## What you'll build

```mermaid
flowchart LR
    subgraph S1["Server_01: control plane"]
        T["Telflo<br/>(Docker Compose)"]
    end
    subgraph S2["Server_02: Kubernetes (k3s)"]
        C["Agent collector"]
    end
    C -- " Connects to Telflo (https) " --> T
```

Server_02 reaches Telflo over the network, so this walkthrough uses
`https`: once both servers are ready, you'll set up TLS (Step 3) before you
install Telflo.

---

## Step 1: Prepare Server_01

Create an Ubuntu 26.04 VM for Server_01, set up as below.
This server will be the control plane that runs Telflo.

- **Ubuntu install:** Full install, with a GUI
- **Dependencies:** Docker Engine, Docker Compose v2

<details>
<summary><b>How to Install Docker Engine and Compose v2</b></summary>

<br>

<dl><dd>

Run these commands in a bash shell on Server_01.

**1. Add Docker's repository**

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" \
| sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
```

**2. Install Docker Engine and Compose v2**

```bash
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

**3. Run Docker without sudo (optional)**

```bash
sudo usermod -aG docker $USER
newgrp docker
```

`newgrp` applies the change to the current shell only. Log out and back in
to apply it everywhere.

</dd></dl>

</details>

---

> [!NOTE]
> Server_02 must be able to reach Server_01 over the network. Write down
> Server_01's IP address now: you'll need it to set up TLS and to install
> Telflo.

## Step 2: Prepare Server_02

Create a second Ubuntu 26.04 VM for Server_02, set up as below.
This server will host the Kubernetes cluster that runs an agent collector.

- **Ubuntu install:** Minimized server, no GUI
- **Dependencies:** k3s (a small Kubernetes distribution), Helm

<details>
<summary><b>How to Install k3s and Helm</b></summary>

<br>

<dl><dd>

Run these commands in a bash shell on Server_02.

**1. Install k3s**

```bash
curl -sfL https://get.k3s.io | sh -
```

**2. Let your user run kubectl without sudo**

```bash
mkdir -p ~/.kube
sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config
sudo chown $USER:$USER ~/.kube/config
chmod 600 ~/.kube/config
echo 'export KUBECONFIG=~/.kube/config' >> ~/.bashrc
export KUBECONFIG=~/.kube/config
```

**3. Install Helm**

```bash
curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
helm version
```

</dd></dl>

</details>

---

## Step 3: Set up TLS

Telflo serves plain `http` unless you put TLS in front of it, and it allows
plain `http` only from Server_01 itself. Server_02 reaches Telflo over the
network, so it needs `https`.

With both servers ready, [set up TLS with your own certificate
authority](setup_tls.md): you'll make the CA and Telflo's certificate and
install nginx on Server_01, then trust the CA on Server_02. Its last step
checks that Server_02 trusts Telflo. Then come back here for Step 4.

---

## Step 4: Quick Deploy Telflo

Copy the command below. It's the Quick Start command from the main README,
with the `https` addresses served by the nginx you installed on Server_01
while [setting up TLS](setup_tls.md) in Step 3.

```sh
# Install Telflo; people reach it at https://YOUR_IP, collectors at https://YOUR_IP:4443
curl -fsSL https://github.com/telflo/telflo/releases/latest/download/install.sh | sh -s -- --email you@example.com --organization "My team" --public-url https://YOUR_IP --agent-url https://YOUR_IP:4443
```

Paste the command in a Server_01 terminal. Replace the organization name, admin email, YOUR_IP (Server_01's IP, in both places), and press enter. 
This will download and install the telflo package using Docker Compose. 

When it has finished installing, you will see a URL allowing you to set the admin pasword. 

![The install output, with the link to set the admin password highlighted](first_admin_with_border.png)

Notice the single use URL in the output. This is used to set the first admin password.
Before you open it, tell Telflo about the proxies in front of it:

```bash
cd telflo-compose-*   # from the folder you ran the install in

# Count two proxies in front of Telflo: your nginx and Telflo's own gateway (an nginx container)
sed -i 's/^TELFLO_TRUST_PROXY_HOPS=.*/TELFLO_TRUST_PROXY_HOPS=2/' .env

# Restart what the change affects
docker compose up -d
```

Telflo counts the proxies in front of it to find each visitor's address.

Copy the URL, and paste it into a browser on Server_01 (the one where you imported the CA). You will be prompted for the admin password. 
Set it, and then login using the admin email and admin password. You will be logged into the app
and your organization (lower left) is selected. 

![Create Basic Config](first_login.png)


## Step 5: Deploy a Configuration

Now we need to create a configuration and deploy it. We'll start with a very simple Configuration.
Click the "+ New configuration" button to create a Blank Configuration and name it "Basic Config". 

Paste the following into the YAML editor (on the right side) and click the "Apply" button in the YAML editor toolbar.

```YAML
receivers:
  file_log:
    include:
      - /var/log/*.log
    start_at: end
    encoding: utf-8
    poll_interval: 200ms
    max_concurrent_files: 1024
    fingerprint_size: 1kb
    max_log_size: 1MiB
    force_flush_period: 500ms
    include_file_name: true
exporters:
  otlp_grpc:
    endpoint: otelcol:4317
    timeout: 5s
    compression: gzip
    tls:
      insecure: true
service:
  pipelines:
    logs:
      receivers: [file_log]
      exporters: [otlp_grpc]

```

The UI should look like this

![Basic Flow](basic_flow.png)

Now click "Save" and "Publish". Once published, the Configuration is ready to deploy to a fleet of machines.

## Step 6: Create a Fleet

On the left menu bar, click "Fleet" to open the fleet management screen. No fleet exits so 
we will get the default screen.

![First Fleet](first_fleet.png)

## Step 7: Configure the Fleet

Click the "+ New Fleet" button and choose "Kubernetes (Helm)" (Server_02 will run k3s deployments). 
Name the fleet "first_fleet" and click "Create Fleet". You should see the fleet overview page. There
are no collectors deployed yet. 

The first thing to do is assign the Basic Config to a Fleet Group (Fleet = collection of machines, Group = 
machines within the Fleet). Click the "Groups" tab and click
the "Assign" tab for the Agent (we'll deploy the collector as an Agent in our kubernetes cluster). 
Choose the "Basic Config" configuration. 

Before you click "Assign," give the collector the CA you trusted while
setting up TLS. The collector runs in a container, and a container doesn't
see the authorities Server_02 trusts: it has its own. Under
"Volumes," click "Add volume" and fill in:

| Field | Value |
|---|---|
| Host path | `/usr/local/share/ca-certificates/telflo-walkthrough-ca.crt` |
| Mount path | `/etc/ssl/certs/telflo-walkthrough-ca.crt` |
| Type | `File` |
| Read-only | checked |

This mounts only your CA, the file you copied to Server_02 while setting up
TLS, into the container's folder of trusted authorities. The collector
trusts every certificate in that folder, so it trusts your CA beside the
public authorities it already knows. Telflo keeps the volume with the group,
so every collector you deploy to it gets it.

Then click "Assign." 

![Select Basic Config](select_basic_config.png)

The fleet now has a configuration assigned and is ready to deploy. 

![Install With Helm](install_with_helm.png)

## Step 8: Deploy a Collector

Click the "Install" button to open the "Install Dialog." Ensure the "Agent" group is selected. 

![Install With Helm Dialog](install_with_helm_dialog.png)

Click the Quick Deploy button to open the quick deploy dialog and then click the "Copy" button to copy 
the quick deploy commands.

![Quick Deploy Copy](quick_deploy_copy.png)

Navigate to a terminal in the Server_02 VM. 

Paste the Quick Deploy command and press enter. It installs the collector
with the volume you added in Step 7. Return to Server_01
and refresh telflo. You should see the collector connected.

![Connected Collector](connected_collector.png)

Congratulations! You've successfully deployed an OpenTelemetry collector using
https to connect to the control plane. Nice Work!