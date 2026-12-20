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
    C -- " Connects to Telflo " --> T
```

> [!NOTE]
> Server_02 must be able to reach Server_01 over the network. Write down
> Server_01's IP address now: you'll need it when you install Telflo.

## Prerequisite: TLS

Telflo serves plain `http` unless you put TLS in front of it, and it allows
plain `http` sign-in only from Server_01 itself. To use Telflo from other
machines over `https`, first
[set up TLS with your own certificate authority](setup_tls.md). It changes
the commands in Step 3 and Step 7.

---

## Step 1: Prepare Server_01

- **Role:** Control plane: runs Telflo
- **Ubuntu install:** Full install, with a GUI
- **Dependencies:** Docker Engine, Docker Compose v2

> [!TIP]
> Already installed? If `docker compose version` prints a v2 version, skip
> ahead.

<details>
<summary><b>Install Docker Engine and Compose v2</b></summary>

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

## Step 2: Prepare Server_02

- **Role:** Kubernetes cluster with an agent collector
- **Ubuntu install:** Minimized server, no GUI
- **Dependencies:** k3s (a small Kubernetes distribution), Helm

> [!TIP]
> Already installed? If `kubectl get nodes` lists a `Ready` node and
> `helm version` prints a version, skip ahead.

<details>
<summary><b>Install k3s and Helm</b></summary>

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

## Step 3: Quick Deploy Telflo

Copy the Quick Start command below (can also be found on the README.md)

```sh
curl -fsSL https://github.com/telflo/telflo/releases/latest/download/install.sh | sh -s -- --email you@example.com --organization "My team" --agent-url http://YOUR_IP:51234
```

Paste the command in a Server_01 terminal. Replace the organization name, admin email, YOUR_IP (the ip of the VM), and press enter. 
This will download and install the telflo package using Docker Compose. 

When it has finished installing, you will see a URL allowing you to set the admin pasword. 

![The install output, with the link to set the admin password highlighted](first_admin_with_border.png)

Copy the URL, and paste it into a browser on Server_01. You will be prompted for the admin password. 
Set it, and then login using the admin email and admin password. You will be logged into the app
and your organization (lower left) is selected. 

![Create Basic Config](first_login.png)


## Step 4: Deploy a Configuration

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

## Step 5: Create a Fleet

On the left menu bar, click "Fleet" to open the fleet management screen. No fleet exits so 
we will get the default screen.

![First Fleet](first_fleet.png)

## Step 6: Configure the Fleet

Click the "+ New Fleet" button and choose "Kubernetes (Helm)" (Server_02 will run k3s deployments). 
Name the fleet "first_fleet" and click "Create Fleet". You should see the fleet overview page. There
are no collectors deployed yet. 

The first thing to do is assign the Basic Config to a Fleet Group (Fleet = collection of machines, Group = 
machines within the Fleet). Click the "Groups" tab and click
the "Assign" tab for the Agent (we'll deploy the collector as an Agent in our kubernetes cluster). 
Choose the "Basic Config" configuration, and click "Assign." 

![Select Basic Config](select_basic_config.png)

The fleet now has a configuration assigned and is ready to deploy. 

![Install With Helm](install_with_helm.png)

## Step 7: Deploy a Collector

Click the "Install" button to open the "Install Dialog." Ensure the "Agent" group is selected. 

![Install With Helm Dialog](install_with_helm_dialog.png)

Click the Quick Deploy button to open the quick deploy dialog and then click the "Copy" button to copy 
the quick deploy commands.

![Quick Deploy Copy](quick_deploy_copy.png)

Navigate to a terminal in the Server_02 VM. 

