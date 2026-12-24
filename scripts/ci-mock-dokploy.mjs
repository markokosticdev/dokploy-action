import http from "node:http";

const port = Number(process.env.MOCK_DOKPLOY_PORT ?? "18080");
const host = process.env.MOCK_DOKPLOY_HOST ?? "127.0.0.1";

const compose = {
  composeId: "cmp_ci",
  name: "web",
  appName: "web",
  composeStatus: "idle",
  description: "",
  env: "",
};

const application = {
  applicationId: "app_ci",
  name: "api",
  appName: "api",
  applicationStatus: "done",
};

const project = {
  projectId: "prj_ci",
  name: "platform",
  environments: [
    {
      environmentId: "env_ci",
      name: "preview",
      compose: [compose],
      applications: [application],
    },
  ],
};

const environment = project.environments[0];

function payloadFor(procedure) {
  switch (procedure) {
    case "compose.one":
      return compose;
    case "compose.search":
      return [compose];
    case "application.one":
      return application;
    case "application.search":
      return [application];
    case "project.one":
      return project;
    case "project.all":
      return [project];
    case "environment.one":
      return environment;
    case "environment.byProjectId":
      return project.environments;
    case "domain.byComposeId":
    case "domain.byApplicationId":
      return [];
    default:
      return {};
  }
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://${host}:${port}`);
  if (url.pathname === "/health") {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("ok");
    return;
  }

  const procedure = url.pathname.replace(/^\/api\//, "");
  const body = JSON.stringify(payloadFor(procedure));
  response.writeHead(200, { "content-type": "application/json" });
  response.end(body);
});

server.listen(port, host, () => {
  process.stdout.write(`mock dokploy listening on http://${host}:${port}\n`);
});
