pipeline {
    agent any

    environment {
        DOCKER_USER = "sanjanaa28"
        BACKEND_IMG = "${DOCKER_USER}/mediqueue-backend:latest"
        FRONTEND_IMG = "${DOCKER_USER}/mediqueue-frontend:latest"
    }

    stages {
        stage('1. Checkout Code') {
            steps {
                git branch: 'main', url: 'https://github.com/SanjanaC28/mediqueue-devops.git'
            }
        }

stage('2. Run API Tests (Newman)') {
        steps {
            bat '''
                cd backend
                call npm install
                start "MediQueueBackend" /B node server.js
                ping 127.0.0.1 -n 6 > nul
                cd ..
                call npx --yes newman run postman/mediqueue_collection.json
                set TEST_STATUS=%ERRORLEVEL%
                taskkill /F /IM node.exe /T 2>nul
                exit /b %TEST_STATUS%
            '''
        }
    }
       

        stage('3. Build Docker Images') {
            steps {
                bat '''
                    docker build -t %BACKEND_IMG% ./backend
                    docker build -t %FRONTEND_IMG% ./frontend
                '''
            }
        }

        stage('4. Push to Docker Hub') {
            steps {
                withCredentials([usernamePassword(credentialsId: 'dockerhub-creds', usernameVariable: 'USER', passwordVariable: 'PASS')]) {
                    bat '''
                        docker login -u %USER% -p %PASS%
                        docker push %BACKEND_IMG%
                        docker push %FRONTEND_IMG%
                    '''
                }
            }
        }

        stage('5. Deploy to Kubernetes') {
            steps {
                bat '''
                    kubectl apply -f k8s/mongo-deployment.yaml
                    kubectl apply -f k8s/backend-deployment.yaml
                    kubectl apply -f k8s/frontend-deployment.yaml
                    kubectl rollout restart deployment/mediqueue-backend
                    kubectl rollout restart deployment/mediqueue-frontend
                '''
            }
        }
                stage('Check Kubernetes Connection') {
            steps {
                withCredentials([
                    file(
                        credentialsId: 'kubeconfig-docker-desktop',
                        variable: 'KUBECONFIG_FILE'
                    )
                ]) {
                    powershell '''
                        Write-Host "Checking Kubernetes connection..."

                        kubectl --kubeconfig "$env:KUBECONFIG_FILE" get nodes

                        if ($LASTEXITCODE -ne 0) {
                            throw "Kubernetes connection failed!"
                        }

                        Write-Host "Kubernetes connection successful!"
                    '''
                }
            }
        }
    }
}