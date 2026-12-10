# Instalação do Zayed AI na VPS

Guia para quem vai instalar o sistema no servidor. O Zayed AI é um único programa em Node.js
(sem banco externo: usa SQLite) que abre o WhatsApp Web num Google Chrome escondido.

## 1. Requisitos do servidor

- Linux (Ubuntu 22.04 ou 24.04 recomendado), mínimo **2 GB de RAM** (cada número de WhatsApp
  conectado abre um Chrome; conte ~300 MB por número) e 10 GB de disco.
- **Node.js 22.13 ou mais novo** (o sistema usa o SQLite que já vem no Node).
- **Google Chrome** (estável).
- **ffmpeg** (para mandar áudios como gravação de voz).
- Um domínio ou subdomínio apontando para o IP da VPS (ex.: `app.seudominio.com.br`).

```bash
# Node.js 22
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs ffmpeg nginx

# Google Chrome
wget https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt-get install -y ./google-chrome-stable_current_amd64.deb
```

## 2. Instalar o sistema

O código está num repositório **privado** do GitHub: `https://github.com/ibrahimzayedx-ui/zayed-ai`.
**Enquanto o repositório estiver público**, basta:

```bash
sudo apt-get install -y git
sudo git clone https://github.com/ibrahimzayedx-ui/zayed-ai.git /opt/zayed-ai
cd /opt/zayed-ai
sudo PUPPETEER_SKIP_DOWNLOAD=true npm ci --omit=dev
sudo cp .env.example .env
```

**Se o repositório voltar a ser privado**, a VPS precisa de uma *deploy key* (chave só de leitura deste repositório):

```bash
sudo apt-get install -y git
sudo mkdir -p -m 700 /root/.ssh
sudo ssh-keygen -t ed25519 -N "" -f /root/.ssh/zayed_deploy -C "vps-zayed"
sudo cat /root/.ssh/zayed_deploy.pub
```

Mande a linha que aparecer (começa com `ssh-ed25519`) para o dono do repositório cadastrar em
GitHub › repositório › Settings › Deploy keys (sem marcar "Allow write access"). Depois:

```bash
printf 'Host github-zayed\n  HostName github.com\n  User git\n  IdentityFile /root/.ssh/zayed_deploy\n  IdentitiesOnly yes\n' | sudo tee -a /root/.ssh/config
sudo git clone git@github-zayed:ibrahimzayedx-ui/zayed-ai.git /opt/zayed-ai
cd /opt/zayed-ai
sudo PUPPETEER_SKIP_DOWNLOAD=true npm ci --omit=dev
sudo cp .env.example .env
```

Edite o `.env`:

```ini
PORT=3000
# Chave longa e aleatória. Gere com:  openssl rand -hex 48
JWT_SECRET=COLE_AQUI
# O sistema fica atrás do nginx
TRUST_PROXY=1
# Caminho do Chrome instalado acima
CHROME_PATH=/usr/bin/google-chrome
# Pix pelo Mercado Pago (Access Token de produção)
MP_ACCESS_TOKEN=
# Endereço público, para o Mercado Pago avisar quando o Pix for pago
PUBLIC_URL=https://app.seudominio.com.br
# E-mail do administrador principal (se vazio, é a primeira conta criada)
PRINCIPAL_ADMIN_EMAIL=seu-email@exemplo.com
# Opcional: voz com IA (também pode ser colocada em Administração › Ajustes)
# ELEVENLABS_API_KEY=
```

Teste rápido: `node server/index.js` deve mostrar `Zayed AI rodando em http://localhost:3000`.
Pare com Ctrl+C.

## 3. Manter rodando (systemd)

Crie `/etc/systemd/system/zayed-ai.service`:

```ini
[Unit]
Description=Zayed AI
After=network.target

[Service]
WorkingDirectory=/opt/zayed-ai
ExecStart=/usr/bin/node server/index.js
Restart=always
RestartSec=5
User=zayed
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

```bash
sudo useradd --system --home /opt/zayed-ai zayed
sudo chown -R zayed:zayed /opt/zayed-ai
sudo systemctl daemon-reload
sudo systemctl enable --now zayed-ai
sudo journalctl -u zayed-ai -f   # ver o log
```

## 4. nginx + HTTPS

`/etc/nginx/sites-available/zayed-ai`:

```nginx
server {
    server_name app.seudominio.com.br;
    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # Atualizações ao vivo do painel (Server-Sent Events): sem buffer e sem tempo limite curto
    location /api/events {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Connection '';
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 1h;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/zayed-ai /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d app.seudominio.com.br
```

Firewall: deixe abertas só as portas 22, 80 e 443 (a 3000 fica só para o próprio servidor).

```bash
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable
```

## 5. Primeiro acesso

**Administrador principal:** a conta com o e-mail de `PRINCIPAL_ADMIN_EMAIL` (peça esse e-mail ao dono do
sistema). Ela tem acesso total, o menu Administração e é a única que exclui contas, usuários e administradores.
Sem essa variável, a primeira conta criada vira a principal.

Abra `https://app.seudominio.com.br`, crie a conta e vá em **Configurações › Conexões** para ler o
QR Code do WhatsApp.

## 6. Backup

Tudo fica em `/opt/zayed-ai/data` (banco `zayed.db`, arquivos enviados em `media/` e o perfil do
WhatsApp em `wa-browser/`). Faça cópia diária dessa pasta, por exemplo:

```bash
# /etc/cron.daily/zayed-backup
tar czf /root/backup-zayed-$(date +%F).tgz -C /opt/zayed-ai data
find /root -name 'backup-zayed-*.tgz' -mtime +14 -delete
```

## 7. Atualizar para uma versão nova

```bash
cd /opt/zayed-ai
sudo systemctl stop zayed-ai
sudo git pull                     # data/ e .env não estão no GitHub: continuam intactos
sudo PUPPETEER_SKIP_DOWNLOAD=true npm ci --omit=dev
sudo chown -R zayed:zayed /opt/zayed-ai
sudo systemctl start zayed-ai
```

## 8. Instalar numa pasta do site (ex.: `/zayed-app/`)

O sistema funciona sem nenhuma alteração nos arquivos de três jeitos:

1. **Na raiz de um domínio ou subdomínio** (`https://app.seudominio.com/app/...`): o Nginx repassa tudo para o Node.
2. **Numa pasta, com o Node atrás do Nginx** (`https://seudominio.com/zayed-app/app/...`): o Nginx repassa
   `/zayed-app/` para o Node. Se ele não tirar a pasta do endereço, coloque `BASE_PATH=/zayed-app` no `.env`.
3. **Arquivos da pasta `public/` servidos numa pasta do site + uma ponte para o servidor**
   (`https://seudominio.com/zayed-app/app.html#/app/...`): as telas ficam depois do `#`. Na pasta `/zayed-app`,
   os pedidos ao servidor vão para a ponte `/zayed/index.php?p=/api/...`. Para usar outra ponte, coloque
   `<script>window.__ZAYED_BASE__ = '/sua/ponte?p=';</script>` no `<head>` das páginas.

Não altere os arquivos do sistema no servidor: as atualizações do GitHub substituem tudo. Se já houver
alterações locais, descarte-as antes de atualizar (`sudo git checkout -- . && sudo git pull`).

**Cloudflare / cache:** os endereços dos arquivos da tela levam a versão (`?v=...`), então cada atualização
usa arquivos novos mesmo com cache. Se o site ainda mostrar a versão antiga, limpe o cache do Cloudflare
(Caching › Purge Everything). Não deixe o Cloudflare guardar os `.html` (eles precisam vir sempre do servidor).
